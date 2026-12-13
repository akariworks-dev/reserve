import { computeEndTime } from './domain/time.js'
import { flexibleWindowProblem } from './utilities/flexibleWindow.js'
import { instant, requireThat, type NormalizedPlan, type NormalizedStep } from '@akariworks/reserve-contracts'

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
export type PlannedLine = {
  service: string
  resource: string
  startTime: string
  endTime: string
  guestCount: number
  blockedStart: number
  blockedEnd: number
  stepId?: string
  role?: string
  required?: boolean
}
export type Allocation = PlannedLine & { units: number }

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
    requireThat(
      end && !flexibleWindowProblem({ config: options, end, service, start }),
      'invalid_plan',
    )
  }
  const { endTime } = computeEndTime({
    startTime: start,
    endTime: end,
    serviceDuration: durationFor(service, row.durationMinutes, options),
    durationType: service.durationType,
    timeZone: options.timezone,
  })
  requireThat(start < endTime, 'invalid_plan')
  requireThat(!end || endTime.getTime() === end.getTime(), 'end_time_mismatch')
  return {
    service: row.serviceId,
    startTime: row.startTime,
    endTime: endTime.toISOString(),
    guestCount: row.guestCount ?? 1,
    blockedStart: start.getTime() - (service.bufferTimeBefore ?? 0) * 60000,
    blockedEnd: endTime.getTime() + (service.bufferTimeAfter ?? 0) * 60000,
  }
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
    const common = { ...window(step, service, options), stepId: step.id }
    const required = new Set(service.requiredResources)
    for (const resource of step.resourceIds) {
      if (!required.has(resource)) lines.push({ ...common, resource })
    }
    for (const resource of [...required].sort()) lines.push({ ...common, resource, required: true })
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
  const delta = Date.parse(startTime) - Math.min(...plan.steps.map((s) => Date.parse(s.startTime)))
  const shift = (at: string) => instant(new Date(Date.parse(at) + delta).toISOString())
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
  const anchor = Math.min(...lines.map((line) => Date.parse(line.startTime)))
  return JSON.stringify(
    lines
      .map((line) => {
        const start = Date.parse(line.startTime)
        const end = Date.parse(line.endTime)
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
