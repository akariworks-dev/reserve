import { configurationFields, configurationId, setting } from './configuration.js'
import type { Settings } from './types.js'
import type { Constraints, ReservePlugin } from './extensions.js'

// Combine restrictions before binding storage. Only the engine acquires locks and reads facts.
const settingsFields = [
  'slotStepMinutes', 'pendingUntil', 'rescheduleStatus', 'holdMs', 'pendingMs', 'maxFlexibleDuration',
] as const
const constraintFields = [
  'maxActivePerOwner', 'cancellationNoticeMinutes', 'rescheduleNoticeMinutes', 'requiredCalendars',
] as const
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
  setting(
    slotStepMinutes === undefined ||
      (Number.isSafeInteger(slotStepMinutes) && slotStepMinutes > 0 && slotStepMinutes <= 1440),
    'settings.slotStepMinutes',
    'invalid_slot_step',
  )
  setting(['start', 'end'].includes(pendingUntil), 'settings.pendingUntil')
  setting(['preserve', 'pending'].includes(rescheduleStatus), 'settings.rescheduleStatus')
  setting(
    pendingMs === undefined || (Number.isSafeInteger(pendingMs) && pendingMs > 0),
    'settings.pendingMs',
  )
  setting(Number.isSafeInteger(holdMs) && holdMs > 0, 'settings.holdMs')
  setting(
    Number.isSafeInteger(maxFlexibleDuration) &&
      maxFlexibleDuration > 0 &&
      maxFlexibleDuration <= 1440,
    'settings.maxFlexibleDuration',
  )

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
