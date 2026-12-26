import { MINUTE_MS } from './domain/units.js'
import type { PlannedLine, Allocation } from './domain/claim.js'
export type { PlannedLine, Allocation } from './domain/claim.js'
import { computeEndTime, earliestStart, visitEpoch } from './domain/time.js'
import { requireThat, type NormalizedPlan, type NormalizedStep } from '@akariworks/reserve-contracts'

export type TimeWindow = { start: number; end: number }
export type StepWindow = TimeWindow & { date: string; step: NormalizedStep }

export interface Service {
  catalogRevision?: number
  id: string
  duration: number
  durationOverride?: { min: number; max: number }
  durationType: 'fixed' | 'flexible' | 'full-day'
  requiredResources: string[]
  active?: boolean
  bufferTimeBefore?: number
  bufferTimeAfter?: number
}
type Options = { allowDurationOverride: boolean; timezone: string; maxFlexibleDuration: number }
export function durationFor(service: Service, minutes: number | undefined, options: Options) {
  if (minutes === undefined) return service.duration
  const limits = service.durationOverride
  requireThat(
    options.allowDurationOverride === true && service.durationType === 'fixed' && limits,
    'duration_forbidden',
    403,
  )
  requireThat(
    Number.isSafeInteger(minutes) && minutes >= limits.min && minutes <= limits.max,
    'invalid_duration',
  )
  return minutes
}

function window(row: NormalizedStep, service: Service, options: Options) {
  const start = new Date(row.startTime)
  const end = row.endTime ? new Date(row.endTime) : undefined
  if (service.durationType === 'flexible') {
    requireThat(end, 'invalid_plan')
    const minutes = (end.getTime() - start.getTime()) / MINUTE_MS
    requireThat(minutes >= service.duration && minutes <= options.maxFlexibleDuration, 'invalid_plan')
  }
  const duration = durationFor(service, row.durationMinutes, options)
  const endTime = computeEndTime(start, service.durationType, duration, options.timezone, end)
  requireThat(start < endTime, 'invalid_plan')
  requireThat(!end || endTime.getTime() === end.getTime(), 'end_time_mismatch')
  return { start: start.getTime(), end: endTime.getTime() }
}

export function serviceBuffers(service: Service) {
  return {
    before: (service.bufferTimeBefore ?? 0) * MINUTE_MS,
    after: (service.bufferTimeAfter ?? 0) * MINUTE_MS,
  }
}

// Generated slots have already passed rangeService duration validation.
export function expandStep(
  lines: PlannedLine[],
  row: NormalizedStep,
  service: Service,
  { start, end }: TimeWindow,
) {
  const { before, after } = serviceBuffers(service)
  const common = {
    service: row.serviceId,
    startTime: row.startTime,
    endTime: row.endTime ?? new Date(end).toISOString(),
    guestCount: row.guestCount ?? 1,
    blockedStart: start - before,
    blockedEnd: end + after,
    stepId: row.id,
  }
  const required = new Set(service.requiredResources)
  for (const resource of row.resourceIds) {
    if (!required.has(resource)) lines.push({ ...common, resource })
  }
  for (const resource of [...required].sort()) lines.push({ ...common, resource, required: true })
}

// Expand a required pool once per explicit step. Simultaneous steps stay independent.
export function planIntent(
  plan: NormalizedPlan,
  services: Map<string, Service>,
  options: Options,
): PlannedLine[] {
  const lines: PlannedLine[] = []
  for (const step of plan.steps) {
    const service = services.get(step.serviceId)!
    expandStep(lines, step, service, window(step, service, options))
  }
  return lines
}

// This comparison concerns occupied resources. A receipt key still binds to the
// original normalized request, including the order of independent steps.
export function fingerprint(lines: (PlannedLine & { units?: number })[], withUnits = false) {
  return JSON.stringify(
    lines
      .map((l) =>
        JSON.stringify([
          l.stepId,
          l.service,
          l.resource,
          l.guestCount,
          l.startTime,
          l.endTime,
          l.blockedStart,
          l.blockedEnd,
          withUnits ? l.units : null,
          withUnits ? l.role : null,
        ]),
      )
      .sort(),
  )
}

export function shiftPlan(plan: NormalizedPlan, startTime: string): NormalizedPlan {
  const delta = Date.parse(startTime) - earliestStart(plan.steps)
  const shift = (at: string) => {
    const shifted = new Date(Date.parse(at) + delta)
    const year = shifted.getUTCFullYear()
    requireThat(year >= 0 && year <= 9999, 'invalid_time')
    return shifted.toISOString()
  }
  return {
    ...plan,
    steps: plan.steps.map((step) => ({
      ...step,
      startTime: shift(step.startTime),
      ...(step.endTime ? { endTime: shift(step.endTime) } : {}),
    })),
  }
}

// A time-only move must not silently change the team, duration or buffer rules.
// Full-day endpoints follow the new local date, which need not have the same length.
export function moveShape(lines: Allocation[], catalog: Map<string, Service>) {
  const epoch = visitEpoch()
  const anchor = earliestStart(lines, epoch)
  return JSON.stringify(
    lines
      .map((line) => {
        const start = epoch(line.startTime)
        const end = epoch(line.endTime)
        return JSON.stringify([
          line.stepId,
          line.service,
          line.resource,
          line.role,
          line.units,
          line.guestCount,
          start - anchor,
          start - line.blockedStart,
          line.blockedEnd - end,
          catalog.get(line.service)?.durationType === 'full-day' ? null : end - start,
        ])
      })
      .sort(),
  )
}
