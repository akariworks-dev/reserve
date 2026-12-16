import type { Options, Resource, Busy } from './types.js'
import type { PlannedLine, Service } from './plan.js'
import {
  requireThat,
  type NormalizedPlan,
  type NormalizedStep,
} from '@akariworks/reserve-contracts'
import type { Occupancy } from './domain/capacity.js'
import { slotStep } from './domain/time.js'
import { capacityProfile, unitsFor } from './domain/capacity.js'
import { deniedBy } from './policies.js'
import { resolveResourceDay } from './domain/schedule.js'
import { getDayKeyInTimezone } from './utilities/timezoneUtils.js'

// Pure evaluator shared by range searches, exact plans and locked writes.
export function decision(
  resources: Map<string, Resource>,
  rows: Busy[],
  now: number,
  options: Options,
  ownerLimitReached: boolean,
  planWindow?: { from: number; to: number },
) {
  const grouped = new Map<string, Occupancy[]>()
  for (const row of rows) {
    requireThat(
      resources.has(row.resource) &&
        Number.isSafeInteger(row.units) &&
        row.units > 0 &&
        Number.isFinite(row.blockedStart) &&
        row.blockedStart < row.blockedEnd &&
        Number.isFinite(row.blockedEnd),
      'invalid_occupancy',
      503,
    )
    // Assignment reads a whole day for ranking. Only overlapping rows
    // contribute to capacity, including simultaneous steps and buffers.
    if (planWindow && (row.blockedEnd <= planWindow.from || row.blockedStart >= planWindow.to))
      continue
    const entries = grouped.get(row.resource) ?? []
    grouped.set(row.resource, entries)
    entries.push({
      ...row,
      blockedStart: new Date(row.blockedStart),
      blockedEnd: new Date(row.blockedEnd),
    })
  }
  const profiles = new Map<string, ReturnType<typeof capacityProfile>>()
  const days = new Map<string, Map<string, ReturnType<typeof resolveResourceDay>>>()
  for (const resource of resources.values()) {
    requireThat(
      Number.isSafeInteger(resource.quantity) &&
        resource.quantity > 0 &&
        ['per-guest', 'per-reservation'].includes(resource.capacityMode) &&
        Array.isArray(resource.schedules),
      'invalid_resource',
    )
  }
  for (const [key, entries] of grouped) {
    profiles.set(key, capacityProfile(entries))
  }
  const clockTimes = new Map<string, number>()
  function day(key: string, date: string) {
    let cache = days.get(key)
    if (!cache) {
      cache = new Map()
      days.set(key, cache)
    }
    if (!cache.has(date)) {
      const { scheduleMode, schedules } = resources.get(key)!
      const hours =
        scheduleMode === 'capacity-only'
          ? { constrained: false, windows: [] }
          : resolveResourceDay(schedules, date, options.timezone, clockTimes)
      if (scheduleMode === 'required') hours.constrained = true
      cache.set(date, hours)
    }
    return cache.get(date)!
  }

  function eligible(
    resource: Resource | undefined,
    line: Pick<PlannedLine, 'resource' | 'service' | 'role'>,
    service: Service,
  ): resource is Resource {
    if (
      !resource ||
      resource.active === false ||
      (line.role !== undefined && resource.role !== line.role)
    ) {
      return false
    }
    const offered = resource.services ?? []
    switch (resource.serviceAccess) {
      case 'none':
        return false
      case 'all':
        return true
      case 'selected':
        return offered.includes(line.service)
      case undefined:
        // Existing catalogs allow an unassigned resource or a required pool.
        return (
          !offered.length ||
          offered.includes(line.service) ||
          service.requiredResources.includes(line.resource)
        )
      default:
        return false
    }
  }

  function eligibleGroup(service: Service, keys: string[], guests: number) {
    return keys.every((key) => {
      const resource = resources.get(key)
      return (
        eligible(resource, { resource: key, service: service.id }, service) &&
        resource.quantity >= unitsFor(resource.capacityMode, guests)
      )
    })
  }

  function allocate(line: PlannedLine) {
    const resource = resources.get(line.resource)!
    return {
      ...line,
      units: unitsFor(resource.capacityMode, line.guestCount),
      ...(resource.role === undefined ? {} : { role: resource.role }),
    }
  }

  function past(start: number) {
    return start < now || (options.pendingUntil === 'start' && start === now)
  }

  // Only for fixed candidates generated on the intersection of all shifts.
  // The planner has already expanded mandatory pools and deduplicated the
  // simultaneous allocations. Only occupied capacity and policies vary by time.
  function prepareFixed(lines: PlannedLine[], service: Service, step: NormalizedStep) {
    // A one-step fixed template has constant selection and duration.
    if (
      ownerLimitReached ||
      (options.definition && !options.definition.matches({ steps: [step] }, lines))
    )
      return () => false
    const occupied: { peak: ReturnType<typeof capacityProfile>; spare: number }[] = []
    for (const line of lines) {
      const resource = resources.get(line.resource)
      if (!eligible(resource, line, service)) return () => false
      const spare = resource.quantity - unitsFor(resource.capacityMode, line.guestCount)
      if (spare < 0) return () => false
      const peak = profiles.get(line.resource)
      if (peak) occupied.push({ peak, spare })
    }
    const before = Date.parse(lines[0].startTime) - lines[0].blockedStart
    const after = lines[0].blockedEnd - Date.parse(lines[0].endTime)
    const template = options.policies.length ? lines.map(allocate) : []
    return ({ start, end }: { start: Date; end: Date }) => {
      if (past(start.getTime())) return false
      if (occupied.length) {
        const from = before ? new Date(start.getTime() - before) : start
        const to = after ? new Date(end.getTime() + after) : end
        for (const { peak, spare } of occupied) {
          if (peak(from, to) > spare) return false
        }
      }
      if (!options.policies.length) return true
      const startTime = start.toISOString()
      const endTime = end.toISOString()
      const blockedStart = start.getTime() - before
      const blockedEnd = end.getTime() + after
      const allocations = template.map((line) => ({
        ...line,
        startTime,
        endTime,
        blockedStart,
        blockedEnd,
      }))
      return !deniedBy(
        options.policies,
        allocations,
        [{ ...step, startTime, endTime }],
        options.timezone,
        now,
      )
    }
  }

  // Check each stage at its own boundaries, including simultaneous sibling claims.
  function conflict(lines: PlannedLine[], services: Map<string, Service>) {
    if (ownerLimitReached) return 'owner_limit'
    const demands = new Map<string, Occupancy[]>()
    const scheduled = new Map<
      string,
      { anchor: number; start: number; end: number; date: string; service: Service }
    >()
    for (const line of lines) {
      const resource = resources.get(line.resource)
      const service = services.get(line.service)!
      if (!eligible(resource, line, service)) {
        return 'resource_unavailable'
      }
      // All allocations of a step share one time window, including its pools.
      const stage = line.stepId!
      let window = scheduled.get(stage)
      if (!window) {
        const start = Date.parse(line.startTime)
        if (past(start)) return 'past'
        const date = getDayKeyInTimezone(new Date(start), options.timezone)
        window = { anchor: -Infinity, start, end: Date.parse(line.endTime), date, service }
        scheduled.set(stage, window)
      }
      const { start, end, date } = window
      const hours = day(line.resource, date)
      // The grid starts at the latest shift start. Capacity-only pools add no anchor.
      if (hours.constrained) {
        const shift = hours.windows.find(
          (w) =>
            w.start.getTime() <= start &&
            start < w.end.getTime() &&
            (service.durationType === 'full-day' || end <= w.end.getTime()),
        )
        if (!shift) return 'outside_schedule'
        window.anchor = Math.max(window.anchor, shift.start.getTime())
      }
      const list = demands.get(line.resource) ?? []
      list.push({
        blockedStart: new Date(line.blockedStart),
        blockedEnd: new Date(line.blockedEnd),
        units: unitsFor(resource.capacityMode, line.guestCount),
      })
      demands.set(line.resource, list)
    }
    for (const { anchor, start, end, service } of scheduled.values()) {
      if (!Number.isFinite(anchor)) return 'outside_schedule'
      if (options.allowOffGrid) continue
      const offset = start - anchor
      const duration =
        service.durationType === 'fixed' ? (end - start) / 60000 : service.duration
      const step = slotStep(duration, options.slotStepMinutes) * 60000
      if (service.durationType === 'full-day' ? offset !== 0 : offset % step !== 0)
        return 'off_grid'
    }
    for (const [key, entries] of demands) {
      const quantity = resources.get(key)!.quantity
      if (entries.length === 1) {
        const [entry] = entries
        const used = profiles.get(key)?.(entry.blockedStart, entry.blockedEnd) ?? 0
        if (used + entry.units > quantity) {
          return 'slot_taken'
        }
      } else {
        const peak = capacityProfile([...(grouped.get(key) ?? []), ...entries])
        if (entries.some((e) => peak(e.blockedStart, e.blockedEnd) > quantity)) return 'slot_taken'
      }
    }
    return null
  }

  function evaluate(lines: PlannedLine[], services: Map<string, Service>, plan: NormalizedPlan) {
    if (options.definition && !options.definition.matches(plan, lines))
      return { reason: 'definition_mismatch' }
    const reason = conflict(lines, services)
    if (reason) return { reason }
    if (options.policies.length) {
      const policy = deniedBy(
        options.policies,
        lines.map(allocate),
        plan.steps,
        options.timezone,
        now,
      )
      if (policy) return { reason: 'policy_denied', policy }
    }
    return null
  }
  return { day, conflict, evaluate, prepareFixed, allocate, eligibleGroup }
}
