import { preparePolicies } from './dist/domain/bookingPolicies.js'
import { validateTimezone } from './dist/utilities/timezoneUtils.js'
import { execute, previewReschedule } from './commands.js'
import { id, requireThat } from './rules.js'
import { check, search } from './search.js'

export { validateCatalog, validateSchedules } from './catalog.js'
export { importClaims } from './import.js'
export { capacityConflicts } from './dist/impact.js'
export { effectiveStatus } from './dist/lifecycle.js'
export { ReservationError } from './rules.js'
export { bookingWindow } from './dist/domain/bookingPolicies.js'

export function createReservationEngine({
  storage, actor, timezone = 'UTC', policies = [], clock = Date.now,
  allowDurationOverride = false, pendingUntil = 'end', rescheduleStatus = 'preserve',
  slotStepMinutes, allowOffGrid = false, allowExpiredReschedule = false, transitionPolicies = [],
  externalBusy, calendarTimeoutMs = 1000, cancellationNoticeMinutes = 0, rescheduleNoticeMinutes = 0,
  newId = () => globalThis.crypto.randomUUID(), holdMs = 300000, maxFlexibleDuration = 1440,
}) {
  validateTimezone(timezone)
  requireThat(slotStepMinutes === undefined || (Number.isSafeInteger(slotStepMinutes) &&
    slotStepMinutes > 0 && slotStepMinutes <= 1440), 'invalid_slot_step')
  requireThat(Array.isArray(transitionPolicies) && transitionPolicies.every(p => typeof p === 'function'),
    'invalid_transition_policy')
  requireThat(['start', 'end'].includes(pendingUntil) && ['preserve', 'pending'].includes(rescheduleStatus))
  requireThat(Number.isSafeInteger(calendarTimeoutMs) && calendarTimeoutMs > 0 && calendarTimeoutMs <= 30000)
  requireThat(Number.isSafeInteger(cancellationNoticeMinutes) && cancellationNoticeMinutes >= 0)
  requireThat(Number.isSafeInteger(rescheduleNoticeMinutes) && rescheduleNoticeMinutes >= 0)
  requireThat(Number.isSafeInteger(holdMs) && holdMs > 0 &&
    Number.isSafeInteger(maxFlexibleDuration) && maxFlexibleDuration > 0 && maxFlexibleDuration <= 1440)
  const options = {
    allowDurationOverride, pendingUntil, rescheduleStatus,
    slotStepMinutes, allowOffGrid: allowOffGrid === true, allowExpiredReschedule: allowExpiredReschedule === true,
    transitionPolicies: [...transitionPolicies],
    actor: id(actor), clock, timezone, policies: preparePolicies(policies), newId,
    holdMs, maxFlexibleDuration, externalBusy, calendarTimeoutMs, cancellationNoticeMinutes, rescheduleNoticeMinutes,
  }
  const command = name => input => execute(storage, options, name, input)
  return {
    availability: {
      search: input => search(storage, options, input),
      check: input => check(storage, options, input),
    },
    bookings: {
      previewReschedule: input => previewReschedule(storage, options, input),
      create: command('create'), reschedule: command('reschedule'),
      confirm: command('confirm'), cancel: command('cancel'),
    },
    holds: { create: command('hold'), release: command('release'), convert: command('convert') },
  }
}
