import { computeEndTime } from './domain/time.js'
import { flexibleWindowProblem } from './utilities/flexibleWindow.js'
import { requireThat, type BookingIntent, type BookingStep, type Stage } from './input.js'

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
  requireThat(options.allowDurationOverride === true && service.durationType === 'fixed' && limits,
    'duration_forbidden', 403)
  requireThat(Number.isSafeInteger(minutes) && minutes >= limits.min && minutes <= limits.max, 'invalid_duration')
  return minutes
}

function window(row: Stage | BookingStep, service: Service, options: Options) {
  const start = new Date(row.startTime)
  const end = row.endTime ? new Date(row.endTime) : undefined
  if (service.durationType === 'flexible') {
    requireThat(end && !flexibleWindowProblem({ config: options, end, service, start }), 'invalid_plan')
  }
  const { endTime } = computeEndTime({
    startTime: start, endTime: end, serviceDuration: durationFor(service, row.durationMinutes, options),
    durationType: service.durationType, timeZone: options.timezone,
  })
  requireThat(start < endTime, 'invalid_plan')
  requireThat(!end || endTime.getTime() === end.getTime(), 'end_time_mismatch')
  return {
    service: row.service, startTime: row.startTime, endTime: endTime.toISOString(),
    guestCount: row.guestCount ?? 1,
    blockedStart: start.getTime() - (service.bufferTimeBefore ?? 0) * 60000,
    blockedEnd: endTime.getTime() + (service.bufferTimeAfter ?? 0) * 60000,
  }
}

export function stageKey(line: PlannedLine) {
  return line.stepId === undefined
    ? JSON.stringify([line.service, line.startTime, line.endTime, line.guestCount])
    : line.stepId
}

// Only the v1 adapter infers a shared step from equal service windows.
// Preserve its historical policy order without ever inheriting the first end.
function legacyPlan(stages: Stage[], services: Map<string, Service>, options: Options) {
  const lines: PlannedLine[] = []
  const used = new Map<string, PlannedLine>()
  function append(line: PlannedLine, required: boolean) {
    const key = JSON.stringify([line.resource, line.startTime])
    const previous = used.get(key)
    if (previous) {
      requireThat(required && stageKey(previous) === stageKey(line), 'invalid_plan')
      return
    }
    if (services.get(line.service)!.requiredResources.includes(line.resource)) line.required = true
    used.set(key, line)
    lines.push(line)
  }
  for (const stage of [...stages.slice(1), stages[0]]) {
    append({ ...window(stage, services.get(stage.service)!, options), resource: stage.resource }, false)
  }
  const expanded = new Set<string>()
  for (const line of lines.slice()) {
    const key = stageKey(line)
    if (expanded.has(key)) continue
    expanded.add(key)
    for (const resource of services.get(line.service)!.requiredResources) {
      append({ ...line, resource, required: true }, true)
    }
  }
  return lines
}

export function planIntent(intent: BookingIntent, services: Map<string, Service>, options: Options): PlannedLine[] {
  if (intent.version === 1) return legacyPlan(intent.stages, services, options)
  return intent.steps.flatMap(step => {
    const service = services.get(step.service)!
    const common = { ...window(step, service, options), stepId: step.id }
    const selected = new Map(step.resources.map(row => [row.id, row.role]))
    for (const id of service.requiredResources) {
      if (!selected.has(id)) selected.set(id, undefined)
    }
    return [...selected].map(([resource, role]) => ({
      ...common, resource, ...(role === undefined ? {} : { role }),
      ...(service.requiredResources.includes(resource) ? { required: true } : {}),
    }))
  })
}

// This comparison concerns occupied resources. A receipt key still binds to the
// original normalized request, including the order of independent steps.
export function fingerprint(lines: (PlannedLine & { units?: number })[], withUnits = false) {
  return JSON.stringify(lines.map(l => JSON.stringify([l.stepId, l.service, l.resource, l.guestCount,
    l.startTime, l.endTime, l.blockedStart, l.blockedEnd, withUnits ? l.units : null, withUnits ? l.role : null])).sort())
}

// A time-only move must not silently change the team, duration or buffer rules.
// Full-day endpoints follow the new local date, which need not have the same length.
export function moveShape(lines: Allocation[], catalog: Map<string, Service>) {
  const anchor = Math.min(...lines.map(line => Date.parse(line.startTime)))
  return JSON.stringify(lines.map(line => {
    const start = Date.parse(line.startTime)
    const end = Date.parse(line.endTime)
    return JSON.stringify([line.stepId, line.service, line.resource, line.role, line.units, line.guestCount,
      start - anchor, start - line.blockedStart, line.blockedEnd - end,
      catalog.get(line.service)?.durationType === 'full-day' ? null : end - start])
  }).sort())
}
