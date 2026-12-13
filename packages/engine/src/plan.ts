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

export function stageKey(line: Pick<PlannedLine, 'stepId' | 'service' | 'startTime' | 'endTime' | 'guestCount'>) {
  return line.stepId === undefined
    ? JSON.stringify([line.service, line.startTime, line.endTime, line.guestCount])
    : line.stepId
}

type BoundStep = {
  common: ReturnType<typeof window> & { stepId?: string }
  selected: Map<string, string | undefined>
}

// Only the v1 adapter infers a shared step from equal service windows.
// Resolve each duration independently before grouping simultaneous resources.
function bindSteps(intent: BookingIntent, services: Map<string, Service>, options: Options): BoundStep[] {
  if (intent.version === 2) {
    return intent.steps.map(step => ({
      common: { ...window(step, services.get(step.service)!, options), stepId: step.id },
      selected: new Map(step.resources.map(row => [row.id, row.role])),
    }))
  }
  const groups = new Map<string, BoundStep>()
  for (const stage of intent.stages) {
    const common = window(stage, services.get(stage.service)!, options)
    const key = stageKey(common)
    const step = groups.get(key) ?? { common, selected: new Map<string, string | undefined>() }
    requireThat(!step.selected.has(stage.resource), 'invalid_plan')
    step.selected.set(stage.resource, undefined)
    groups.set(key, step)
  }
  return [...groups.values()]
}

// The same step must present the same resources to a policy regardless of
// request form or whether a required pool was also selected explicitly.
export function planIntent(intent: BookingIntent, services: Map<string, Service>, options: Options): PlannedLine[] {
  const lines: PlannedLine[] = []
  const used = intent.version === 1 ? new Set<string>() : undefined
  for (const { common, selected } of bindSteps(intent, services, options)) {
    const required = new Set(services.get(common.service)!.requiredResources)
    const explicit = [...selected.keys()].filter(id => !required.has(id)).sort()
    for (const resource of explicit.concat([...required].sort())) {
      // Only v2 can express separate simultaneous demands on one resource.
      if (used) {
        const key = JSON.stringify([resource, common.startTime])
        requireThat(!used.has(key), 'invalid_plan')
        used.add(key)
      }
      const role = selected.get(resource)
      lines.push({
        ...common, resource, ...(role === undefined ? {} : { role }),
        ...(required.has(resource) ? { required: true } : {}),
      })
    }
  }
  return lines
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
