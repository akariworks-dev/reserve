import { isValidDayKey } from './utilities/timezoneUtils.js'

export class ReservationError extends Error {
  constructor(readonly code: string, readonly status = 400) {
    super(code)
  }
}

export function requireThat(value: unknown, code = 'invalid_input', status = 400): asserts value {
  if (!value) throw new ReservationError(code, status)
}

export function id(value: unknown): string {
  requireThat(typeof value === 'string' && value.length > 0 && value.length <= 128)
  return value
}

export function fields(value: unknown, allowed: string[]): asserts value is Record<string, unknown> {
  requireThat(value && typeof value === 'object' && !Array.isArray(value))
  requireThat(Object.keys(value).every(key => allowed.includes(key)), 'unknown_field')
}

export function instant(value: unknown): string {
  requireThat(typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/.test(value) &&
    isValidDayKey(value.slice(0, 10)) && Number.isFinite(Date.parse(value)), 'invalid_time')
  return new Date(value).toISOString()
}

type Timing = {
  service: string
  startTime: string
  endTime?: string
  durationMinutes?: number
  guestCount?: number
}
export type Stage = Timing & { resource: string }
export type StepResource = { id: string; role?: string }
export type BookingStep = Timing & { id: string; resources: StepResource[] }
export type BookingIntent = { version: 1; stages: Stage[] } | { version: 2; steps: BookingStep[] }
export type PlanInput = { stages: Stage[]; steps?: never } | { steps: BookingStep[]; stages?: never }

const common = ['service', 'guestCount', 'startTime', 'endTime', 'durationMinutes']
function timing(input: Record<string, unknown>) {
  const { guestCount = 1, durationMinutes, startTime, endTime } = input
  requireThat(typeof guestCount === 'number' && Number.isSafeInteger(guestCount) && guestCount > 0)
  requireThat(durationMinutes === undefined || (typeof durationMinutes === 'number' &&
    Number.isSafeInteger(durationMinutes) && durationMinutes > 0), 'invalid_duration')
  return {
    guestCount, startTime: instant(startTime),
    ...(endTime === undefined ? {} : { endTime: instant(endTime) }),
    ...(durationMinutes === undefined ? {} : { durationMinutes }),
  }
}

// Keep the v1 JSON key order for receipts already committed by 0.2.x.
export function normalize(stages: unknown): Stage[] {
  requireThat(Array.isArray(stages) && stages.length > 0 && stages.length <= 16)
  return stages.map(stage => {
    fields(stage, [...common, 'resource'])
    return { service: id(stage.service), resource: id(stage.resource), ...timing(stage) }
  })
}

export function normalizeIntent(input: { stages?: unknown; steps?: unknown }): BookingIntent {
  if (input.steps === undefined) return { version: 1, stages: normalize(input.stages) }
  const { steps } = input
  requireThat(input.stages === undefined && Array.isArray(steps) && steps.length > 0 && steps.length <= 16)
  const ids = new Set<string>()
  let count = 0
  return { version: 2, steps: steps.map(step => {
    fields(step, [...common, 'id', 'resources'])
    const stepId = id(step.id)
    requireThat(!ids.has(stepId), 'duplicate_step')
    ids.add(stepId)
    requireThat(Array.isArray(step.resources) && step.resources.length > 0)
    count += step.resources.length
    requireThat(count <= 16, 'too_many_resources')
    const seen = new Set<string>()
    const resources = step.resources.map(item => {
      fields(item, ['id', 'role'])
      const key = id(item.id)
      requireThat(!seen.has(key), 'duplicate_resource')
      seen.add(key)
      return { id: key, ...(item.role === undefined ? {} : { role: id(item.role) }) }
    })
    resources.sort((a, b) => a.id < b.id ? -1 : 1)
    return { id: stepId, service: id(step.service), ...timing(step), resources }
  }) }
}

export function entries(intent: BookingIntent) {
  return intent.version === 1 ? intent.stages : intent.steps
}

// A shorthand move preserves elapsed offsets, explicit ends and overrides.
// The locked planner still checks schedules, permissions, DST and catalog drift.
export function shiftIntent(intent: BookingIntent, startTime: string): BookingIntent {
  const rows = entries(intent)
  const delta = Date.parse(startTime) - Math.min(...rows.map(row => Date.parse(row.startTime)))
  const shift = (at: string) => instant(new Date(Date.parse(at) + delta).toISOString())
  const move = <T extends Timing>(row: T) => ({
    ...row, startTime: shift(row.startTime), ...(row.endTime ? { endTime: shift(row.endTime) } : {}),
  })
  return intent.version === 1
    ? { version: 1, stages: intent.stages.map(move) }
    : { version: 2, steps: intent.steps.map(move) }
}
