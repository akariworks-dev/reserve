import { fields, id, requireThat } from '@reserve/contracts'
import type { ReservePlugin, Rules } from './types.js'

export type CalendarRequirement = Readonly<{ code: string; maxAgeMs: number }>
export type Constraints = Pick<
  Rules,
  'maxActivePerOwner' | 'cancellationNoticeMinutes' | 'rescheduleNoticeMinutes'
> & {
  requiredCalendars?: readonly CalendarRequirement[]
}

// Combine restrictions before binding storage. Only the engine acquires locks and reads facts.
export function constraints(rules: Rules, plugins: readonly ReservePlugin[]) {
  let limit: number | undefined
  let cancel = 0
  let move = 0
  const calendars = new Map<string, number>()
  const entries: Constraints[] = [rules]
  for (const { constraints: entry } of plugins) {
    if (entry === undefined) continue
    fields(entry, [
      'maxActivePerOwner',
      'cancellationNoticeMinutes',
      'rescheduleNoticeMinutes',
      'requiredCalendars',
    ])
    entries.push(entry)
  }
  for (const entry of entries) {
    const {
      maxActivePerOwner,
      cancellationNoticeMinutes = 0,
      rescheduleNoticeMinutes = 0,
      requiredCalendars = [],
    } = entry
    if (maxActivePerOwner !== undefined) {
      requireThat(
        Number.isSafeInteger(maxActivePerOwner) && maxActivePerOwner > 0,
        'invalid_owner_limit',
      )
      limit = Math.min(limit ?? Infinity, maxActivePerOwner)
    }
    for (const minutes of [cancellationNoticeMinutes, rescheduleNoticeMinutes]) {
      requireThat(Number.isSafeInteger(minutes) && minutes >= 0, 'invalid_notice')
    }
    cancel = Math.max(cancel, cancellationNoticeMinutes)
    move = Math.max(move, rescheduleNoticeMinutes)
    requireThat(Array.isArray(requiredCalendars), 'invalid_calendar_requirement')
    for (const item of requiredCalendars) {
      fields(item, ['code', 'maxAgeMs'])
      const code = id(item.code)
      const age = item.maxAgeMs
      requireThat(
        typeof age === 'number' && Number.isSafeInteger(age) && age >= 0,
        'invalid_calendar_requirement',
      )
      calendars.set(code, Math.min(calendars.get(code) ?? Infinity, age))
    }
  }
  return {
    settings: {
      ...rules,
      maxActivePerOwner: limit,
      cancellationNoticeMinutes: cancel,
      rescheduleNoticeMinutes: move,
    },
    calendars: Array.from(calendars, ([code, maxAgeMs]) => ({ code, maxAgeMs })),
  }
}

export function ownerQuota({ maxActive }: { maxActive: number }): ReservePlugin {
  requireThat(Number.isSafeInteger(maxActive) && maxActive > 0, 'invalid_owner_limit')
  return { name: 'owner-quota', constraints: { maxActivePerOwner: maxActive } }
}
function noticeMinutes(hours: number) {
  requireThat(
    typeof hours === 'number' && Number.isSafeInteger(hours * 60) && hours >= 0,
    'invalid_notice',
  )
  return hours * 60
}
export function cancellationWindow({ hours }: { hours: number }): ReservePlugin {
  return {
    name: 'cancellation-window',
    constraints: { cancellationNoticeMinutes: noticeMinutes(hours) },
  }
}
export function rescheduleWindow({ hours }: { hours: number }): ReservePlugin {
  return {
    name: 'reschedule-window',
    constraints: { rescheduleNoticeMinutes: noticeMinutes(hours) },
  }
}
export function requireCalendar({ code, maxAgeMs }: CalendarRequirement): ReservePlugin {
  return {
    name: id('calendar-' + id(code)),
    constraints: { requiredCalendars: [{ code, maxAgeMs }] },
  }
}
