import type { Options, Resource, Busy } from './types.js'
import { matchesSteps } from './requirements.js'
import type { PlannedLine, Service, SlotTimes } from './plan.js'
import {
  requireThat,
  type NormalizedPlan,
  type NormalizedStep,
} from '@akariworks/reserve-contracts'
import type { Occupancy } from './domain/capacity.js'
import { firstBookableMs, slotStep } from './domain/time.js'
import { capacityProfile, exceedsCapacity, unitsFor } from './domain/capacity.js'
import type { PolicyAllocation } from './extensions.js'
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
  slots?: SlotTimes,
  checkMove?: (lines: PolicyAllocation[]) => { reason: string; policy: string } | undefined,
) {
  const grouped = new Map<string, Occupancy[]>()
  for (const row of rows) {
    requireThat(resources.has(row.resource), 'invalid_occupancy', 503)
    // Assignment reads a whole day for ranking. Only overlapping rows
    // contribute to capacity, including simultaneous steps and buffers.
    if (planWindow && (row.blockedEnd <= planWindow.from || row.blockedStart >= planWindow.to))
      continue
    grouped.getOrInsertComputed(row.resource, () => []).push(row)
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
    const cache = days.getOrInsertComputed(key, () => new Map())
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

  const earliest = firstBookableMs(now, options.pendingUntil)

  const hasPolicies = options.policies.booking.length > 0 || !!checkMove

  function policyIssue(allocations: PolicyAllocation[], steps: NormalizedStep[]) {
    if (options.policies.booking.length) {
      const policy = deniedBy(options.policies.booking, allocations, steps, options.timezone, now)
      if (policy) return { reason: 'policy_denied', policy }
    }
    return checkMove?.(allocations) ?? null
  }

  // Only for fixed candidates generated on the intersection of all shifts.
  // The planner has already expanded mandatory pools and deduplicated the
  // simultaneous allocations. Only occupied capacity and policies vary by time.
  function prepareFixed(
    lines: PlannedLine[], service: Service, step: NormalizedStep, sharedDenials?: Set<number>,
  ) {
    // A one-step fixed template has constant selection and duration.
    if (
      ownerLimitReached ||
      (options.definition && !options.definition.matches({ steps: [step] }, lines))
    )
      return () => false
    const occupied: { peak: ReturnType<typeof capacityProfile>; spare: number; shared: boolean }[] = []
    for (const line of lines) {
      const resource = resources.get(line.resource)
      if (!eligible(resource, line, service)) return () => false
      const spare = resource.quantity - unitsFor(resource.capacityMode, line.guestCount)
      if (spare < 0) return () => false
      const peak = profiles.get(line.resource)
      if (peak) occupied.push({
        peak, spare, shared: !!sharedDenials && service.requiredResources.includes(line.resource),
      })
    }
    // A shared failure settles this start for every remaining alternative.
    if (sharedDenials) occupied.sort((a, b) => Number(b.shared) - Number(a.shared))
    const before = (service.bufferTimeBefore ?? 0) * 60000
    const after = (service.bufferTimeAfter ?? 0) * 60000
    const template = hasPolicies ? lines.map(allocate) : []
    return ({ start, end }: { start: Date; end: Date }) => {
      if (start.getTime() < earliest) return false
      if (occupied.length) {
        const from = start.getTime() - before
        const to = end.getTime() + after
        for (const { peak, spare, shared } of occupied) {
          if (peak(from, to) > spare) {
            if (shared) sharedDenials?.add(start.getTime())
            return false
          }
        }
      }
      if (!hasPolicies) return true
      const startTime = start.toISOString()
      const endTime = end.toISOString()
      const blockedStart = start.getTime() - before
      const blockedEnd = end.getTime() + after
      const allocations = template.map((line) => ({
        ...line,
        startTime,
        endTime,
        startMs: start.getTime(),
        endMs: end.getTime(),
        blockedStart,
        blockedEnd,
      }))
      return !policyIssue(allocations, [{ ...step, startTime, endTime }])
    }
  }

  // Check each stage at its own boundaries, including simultaneous sibling claims.
  function inspect(lines: PlannedLine[], services: Map<string, Service>) {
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
        const visit = slots?.get(line)
        const start = visit?.start ?? Date.parse(line.startTime)
        if (start < earliest) return 'past'
        const date = visit?.date ?? getDayKeyInTimezone(new Date(start), options.timezone)
        window = { anchor: -Infinity, start, end: visit?.end ?? Date.parse(line.endTime), date, service }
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
      demands.getOrInsertComputed(line.resource, () => []).push({
        blockedStart: line.blockedStart,
        blockedEnd: line.blockedEnd,
        units: unitsFor(resource.capacityMode, line.guestCount),
      })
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
      if (exceedsCapacity(entries, quantity, profiles.get(key))) return 'slot_taken'
    }
    return scheduled
  }

  function conflict(lines: PlannedLine[], services: Map<string, Service>) {
    const result = inspect(lines, services)
    return typeof result === 'string' ? result : null
  }

  function evaluate(
    lines: PlannedLine[],
    services: Map<string, Service>,
    plan: NormalizedPlan,
  ): { reason: string; policy?: string } | null {
    const definition = options.definition
    if (definition) {
      const valid = slots
        ? matchesSteps(definition, plan, lines.flatMap(line => slots.get(line) ?? []))
        : definition.matches(plan, lines)
      if (!valid) return { reason: 'definition_mismatch' }
    }
    const scheduled = inspect(lines, services)
    if (typeof scheduled === 'string') return { reason: scheduled }
    if (!hasPolicies) return null
    const allocations = lines.map((line) => {
      const { start, end } = scheduled.get(line.stepId!)!
      return Object.assign(allocate(line), { startMs: start, endMs: end })
    })
    return policyIssue(allocations, plan.steps)
  }
  return { day, conflict, evaluate, prepareFixed, allocate, eligibleGroup }
}
