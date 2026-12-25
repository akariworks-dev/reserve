import type { IntervalWork } from './queryWork.js'
import { partialCapacity } from './domain/partialCapacity.js'
import { MINUTE_MS } from './domain/units.js'
import { eligible } from './domain/resourceEligibility.js'
import { fixedAvailability } from './domain/fixedAvailability.js'
import type { Options, Resource, Busy } from './types.js'
import { matchesSteps } from './requirements.js'
import type { PlannedLine, Service, StepWindow } from './plan.js'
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
import { calendarContext, resolveResourceDay } from './domain/schedule.js'
import { getDayKeyInTimezone } from './utilities/timezoneUtils.js'

function resourceProfiles(
  resources: Map<string, Resource>, rows: Busy[], planWindow?: { from: number; to: number },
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
  return profiles
}

function scheduleLookup(resources: Map<string, Resource>, calendar: ReturnType<typeof calendarContext>) {
  const days = new Map<string, Map<string, ReturnType<typeof resolveResourceDay>>>()
  return function day(key: string, date: string) {
    const cache = days.getOrInsertComputed(key, () => new Map())
    if (!cache.has(date)) {
      const { scheduleMode, schedules } = resources.get(key)!
      const hours =
        scheduleMode === 'capacity-only'
          ? { constrained: false, windows: [] }
          : resolveResourceDay(schedules, date, calendar)
      if (scheduleMode === 'required') hours.constrained = true
      cache.set(date, hours)
    }
    return cache.get(date)!
  }
}

// Pure evaluator shared by range searches, exact plans and locked writes.
export function decision(
  resources: Map<string, Resource>,
  rows: Busy[],
  now: number,
  options: Options,
  ownerLimitReached: boolean,
  planWindow?: { from: number; to: number },
  checkMove?: (lines: PolicyAllocation[]) => { reason: string; policy: string } | undefined,
  searchRange?: { from: string; to: string },
) {
  const profiles = resourceProfiles(resources, rows, planWindow)
  const day = scheduleLookup(resources, calendarContext(options.timezone, searchRange))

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

  const fixedContext = {
    definition: options.definition, resources, profiles, ownerLimitReached, earliest,
    hasPolicies, allocate, policyIssue,
  }
  function prepareFixed(lines: PlannedLine[], service: Service, step: NormalizedStep, preferShared: boolean) {
    return fixedAvailability(fixedContext, lines, service, step, preferShared)
  }

  // Check each stage at its own boundaries, including simultaneous sibling claims.
  function inspect(
    lines: PlannedLine[], services: Map<string, Service>, windows?: readonly StepWindow[],
  ) {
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
        // The planner supplies one window per step in expansion order.
        const visit = windows?.[scheduled.size]
        if (visit) requireThat(visit.step.id === stage, 'invalid_plan')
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
            w.start <= start &&
            start < w.end &&
            (service.durationType === 'full-day' || end <= w.end),
        )
        if (!shift) return 'outside_schedule'
        window.anchor = Math.max(window.anchor, shift.start)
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
        service.durationType === 'fixed' ? (end - start) / MINUTE_MS : service.duration
      const step = slotStep(duration, options.slotStepMinutes) * MINUTE_MS
      if (service.durationType === 'full-day' ? offset !== 0 : offset % step !== 0)
        return 'off_grid'
    }
    for (const [key, entries] of demands) {
      const quantity = resources.get(key)!.quantity
      if (exceedsCapacity(entries, quantity, profiles.get(key))) return 'slot_taken'
    }
    return scheduled
  }

  function conflict(lines: PlannedLine[], services: Map<string, Service>, windows?: readonly StepWindow[]) {
    const result = inspect(lines, services, windows)
    return typeof result === 'string' ? result : null
  }

  function evaluate(
    lines: PlannedLine[],
    services: Map<string, Service>,
    plan: NormalizedPlan,
    windows?: readonly StepWindow[],
  ): { reason: string; policy?: string } | null {
    const definition = options.definition
    if (definition) {
      const valid = windows
        ? matchesSteps(definition, plan, windows)
        : definition.matches(plan, lines)
      if (!valid) return { reason: 'definition_mismatch' }
    }
    const scheduled = inspect(lines, services, windows)
    if (typeof scheduled === 'string') return { reason: scheduled }
    if (!hasPolicies) return null
    const allocations = lines.map((line) => {
      const { start, end } = scheduled.get(line.stepId!)!
      return Object.assign(allocate(line), { startMs: start, endMs: end })
    })
    return policyIssue(allocations, plan.steps)
  }
  const createPartialCapacity = () => partialCapacity(resources, profiles)
  function overloads(
    work: IntervalWork, key: string, guests: number, start: number, end: number,
    visit: (a: number, b: number) => number | void,
  ) {
    const profile = profiles.get(key)
    if (!profile) return
    const resource = resources.get(key)!
    const remaining = resource.quantity - unitsFor(resource.capacityMode, guests)
    work.intervalScans = (work.intervalScans ?? 0) + profile.overloads(start, end, remaining, visit)
  }
  return {
    day, conflict, evaluate, prepareFixed, allocate, eligibleGroup, createPartialCapacity,
    hasOccupancy: profiles.size > 0,
    overloads: hasPolicies || ownerLimitReached || options.definition ? undefined : overloads,
  }
}

export function seriesChecks(checks: ReturnType<typeof decision>) {
  // Keep the series-support contract. Only the internal planner may provide
  // precomputed windows. The public fixed check still reports a boolean.
  function conflict(lines: PlannedLine[], services: Map<string, Service>) {
    return checks.conflict(lines, services)
  }
  function evaluate(lines: PlannedLine[], services: Map<string, Service>, plan: NormalizedPlan) {
    return checks.evaluate(lines, services, plan)
  }
  function prepareFixed(
    lines: PlannedLine[], service: Service, step: NormalizedStep, sharedDenials?: Set<number>,
  ) {
    const verdict = checks.prepareFixed(lines, service, step, !!sharedDenials)
    return ({ start, end }: { start: Date; end: Date }) => {
      const result = verdict({ start: start.getTime(), end: end.getTime() })
      if (result === 'shared-capacity-exceeded') sharedDenials?.add(start.getTime())
      return result === 'available'
    }
  }
  function day(key: string, date: string) {
    const hours = checks.day(key, date)
    const windows = hours.windows.map(({ start, end }) => ({ end: new Date(end), start: new Date(start) }))
    return { ...hours, windows }
  }
  const { allocate, eligibleGroup } = checks
  return { day, conflict, evaluate, prepareFixed, allocate, eligibleGroup }
}
