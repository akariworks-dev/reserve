import * as rules from './domain/configurationRules.js'
import { configurationFields, setting } from './configuration.js'
import type { Settings } from './types.js'
import type { Constraints, ReservePlugin } from './extensions.js'

// Combine restrictions before binding storage. Only the engine acquires locks and reads facts.
const settingsFields = Object.keys(rules.settings) as (keyof Settings)[]
const constraintFields = Object.keys(rules.constraints) as (keyof Constraints)[]
const calendarFields = Object.keys(rules.calendar) as (keyof typeof rules.calendar)[]
const obsolete = ['rules', 'bookingPolicies', 'transitionPolicies', ...settingsFields, ...constraintFields]
const hostOnly = [
  ...obsolete, 'settings', 'constraints', 'plugins', 'definitions', 'outbox', 'delivery',
  'requestPolicies', 'reserve', 'clock', 'observe', 'newId', 'consumers',
]

// Authorizers may attach identity metadata. Reject configuration that would be discarded.
export function assertRequestFields(context: object) {
  setting(!!context && typeof context === 'object', 'context')
  for (const key of hostOnly) setting(!(key in context), key, 'unknown_field')
}

function compileSettings(settings: Settings) {
  configurationFields(settings, 'settings', settingsFields)
  const {
    slotStepMinutes,
    pendingUntil = 'end',
    rescheduleStatus = 'preserve',
    holdMs = 300000,
    pendingMs,
    maxFlexibleDuration = 1440,
  } = settings
  const check = rules.settings
  setting(slotStepMinutes === undefined || check.slotStepMinutes(slotStepMinutes),
    'settings.slotStepMinutes', 'invalid_slot_step')
  setting(check.pendingUntil(pendingUntil), 'settings.pendingUntil')
  setting(check.rescheduleStatus(rescheduleStatus), 'settings.rescheduleStatus')
  setting(pendingMs === undefined || check.pendingMs(pendingMs), 'settings.pendingMs')
  setting(check.holdMs(holdMs), 'settings.holdMs')
  setting(check.maxFlexibleDuration(maxFlexibleDuration), 'settings.maxFlexibleDuration')

  return { slotStepMinutes, pendingUntil, rescheduleStatus, holdMs, pendingMs, maxFlexibleDuration }
}

export function compileConstraints(
  settings: Settings = {},
  host: Constraints = {},
  plugins: readonly ReservePlugin[] = [],
) {
  const defaults = compileSettings(settings)
  let limit: number | undefined
  let cancel = 0
  let move = 0
  const calendars = new Map<string, number>()
  function merge(entry: Constraints, path: string) {
    configurationFields(entry, path, constraintFields)
    const {
      maxActivePerOwner,
      cancellationNoticeMinutes = 0,
      rescheduleNoticeMinutes = 0,
      requiredCalendars = [],
    } = entry
    const check = rules.constraints
    if (maxActivePerOwner !== undefined) {
      setting(
        check.maxActivePerOwner(maxActivePerOwner),
        path + '.maxActivePerOwner',
        'invalid_owner_limit',
      )
      limit = Math.min(limit ?? Infinity, maxActivePerOwner)
    }
    setting(
      check.cancellationNoticeMinutes(cancellationNoticeMinutes),
      path + '.cancellationNoticeMinutes',
      'invalid_notice',
    )
    setting(
      check.rescheduleNoticeMinutes(rescheduleNoticeMinutes),
      path + '.rescheduleNoticeMinutes',
      'invalid_notice',
    )
    cancel = Math.max(cancel, cancellationNoticeMinutes)
    move = Math.max(move, rescheduleNoticeMinutes)
    setting(
      check.requiredCalendars(requiredCalendars),
      path + '.requiredCalendars',
      'invalid_calendar_requirement',
    )
    for (const [index, item] of requiredCalendars.entries()) {
      const at = path + '.requiredCalendars[' + index + ']'
      configurationFields(item, at, calendarFields)
      const code = item.code
      setting(rules.calendar.code(code), at + '.code')
      const age = item.maxAgeMs
      setting(rules.calendar.maxAgeMs(age), at + '.maxAgeMs', 'invalid_calendar_requirement')
      calendars.set(code, Math.min(calendars.get(code) ?? Infinity, age))
    }
  }
  merge(host, 'constraints')
  for (const [index, plugin] of plugins.entries()) {
    if (plugin.constraints !== undefined) merge(plugin.constraints, 'plugins[' + index + '].constraints')
  }
  return {
    settings: {
      ...defaults,
      maxActivePerOwner: limit,
      cancellationNoticeMinutes: cancel,
      rescheduleNoticeMinutes: move,
    },
    calendars: Array.from(calendars, ([code, maxAgeMs]) => ({ code, maxAgeMs })),
  }
}
