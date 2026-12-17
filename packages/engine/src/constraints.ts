import { id, requireThat } from '@akariworks/reserve-contracts'
import { configurationFields, configurationId, setting } from './configuration.js'
import type { Rules } from './types.js'
import type { CalendarRequirement, Constraints, ReservePlugin } from './extensions.js'

// Combine restrictions before binding storage. Only the engine acquires locks and reads facts.
export function constraints(rules: Rules, plugins: readonly ReservePlugin[]) {
  configurationFields(rules, 'rules', [
    'maxActivePerOwner',
    'cancellationNoticeMinutes',
    'rescheduleNoticeMinutes',
    'slotStepMinutes',
    'pendingUntil',
    'rescheduleStatus',
    'holdMs',
    'pendingMs',
    'maxFlexibleDuration',
  ])
  const {
    slotStepMinutes,
    pendingUntil = 'end',
    rescheduleStatus = 'preserve',
    holdMs = 300000,
    pendingMs,
    maxFlexibleDuration = 1440,
  } = rules
  setting(
    slotStepMinutes === undefined ||
      (Number.isSafeInteger(slotStepMinutes) && slotStepMinutes > 0 && slotStepMinutes <= 1440),
    'rules.slotStepMinutes',
    'invalid_slot_step',
  )
  setting(['start', 'end'].includes(pendingUntil), 'rules.pendingUntil')
  setting(['preserve', 'pending'].includes(rescheduleStatus), 'rules.rescheduleStatus')
  setting(
    pendingMs === undefined || (Number.isSafeInteger(pendingMs) && pendingMs > 0),
    'rules.pendingMs',
  )
  setting(Number.isSafeInteger(holdMs) && holdMs > 0, 'rules.holdMs')
  setting(
    Number.isSafeInteger(maxFlexibleDuration) &&
      maxFlexibleDuration > 0 &&
      maxFlexibleDuration <= 1440,
    'rules.maxFlexibleDuration',
  )

  let limit: number | undefined
  let cancel = 0
  let move = 0
  const calendars = new Map<string, number>()
  function merge(entry: Constraints, path: string) {
    const {
      maxActivePerOwner,
      cancellationNoticeMinutes = 0,
      rescheduleNoticeMinutes = 0,
      requiredCalendars = [],
    } = entry
    if (maxActivePerOwner !== undefined) {
      setting(
        Number.isSafeInteger(maxActivePerOwner) && maxActivePerOwner > 0,
        path + '.maxActivePerOwner',
        'invalid_owner_limit',
      )
      limit = Math.min(limit ?? Infinity, maxActivePerOwner)
    }
    setting(
      Number.isSafeInteger(cancellationNoticeMinutes) && cancellationNoticeMinutes >= 0,
      path + '.cancellationNoticeMinutes',
      'invalid_notice',
    )
    setting(
      Number.isSafeInteger(rescheduleNoticeMinutes) && rescheduleNoticeMinutes >= 0,
      path + '.rescheduleNoticeMinutes',
      'invalid_notice',
    )
    cancel = Math.max(cancel, cancellationNoticeMinutes)
    move = Math.max(move, rescheduleNoticeMinutes)
    setting(
      Array.isArray(requiredCalendars),
      path + '.requiredCalendars',
      'invalid_calendar_requirement',
    )
    for (const [index, item] of requiredCalendars.entries()) {
      const at = path + '.requiredCalendars[' + index + ']'
      configurationFields(item, at, ['code', 'maxAgeMs'])
      const code = configurationId(item.code, at + '.code')
      const age = item.maxAgeMs
      setting(
        typeof age === 'number' && Number.isSafeInteger(age) && age >= 0,
        at + '.maxAgeMs',
        'invalid_calendar_requirement',
      )
      calendars.set(code, Math.min(calendars.get(code) ?? Infinity, age))
    }
  }
  merge(rules, 'rules')
  for (const [index, { constraints: entry }] of plugins.entries()) {
    if (entry === undefined) continue
    const path = `plugins[${index}].constraints`
    configurationFields(entry, path, [
      'maxActivePerOwner',
      'cancellationNoticeMinutes',
      'rescheduleNoticeMinutes',
      'requiredCalendars',
    ])
    merge(entry, path)
  }
  return {
    settings: {
      slotStepMinutes,
      pendingUntil,
      rescheduleStatus,
      holdMs,
      pendingMs,
      maxFlexibleDuration,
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
