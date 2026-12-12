import { preparePolicies } from './dist/domain/bookingPolicies.js'
import { validateTimezone } from './dist/utilities/timezoneUtils.js'
import { execute } from './commands.js'
import { id, requireThat } from './rules.js'
import { search } from './search.js'

export { ReservationError } from './rules.js'
export { bookingWindow } from './dist/domain/bookingPolicies.js'

export function createReservationEngine({
  storage, actor, timezone = 'UTC', policies = [], clock = Date.now,
  newId = () => globalThis.crypto.randomUUID(), holdMs = 300000, maxFlexibleDuration = 1440,
}) {
  validateTimezone(timezone)
  requireThat(Number.isSafeInteger(holdMs) && holdMs > 0 &&
    Number.isSafeInteger(maxFlexibleDuration) && maxFlexibleDuration > 0 && maxFlexibleDuration <= 1440)
  const options = {
    actor: id(actor), clock, timezone, policies: preparePolicies(policies), newId,
    holdMs, maxFlexibleDuration,
  }
  const command = name => input => execute(storage, options, name, input)
  return {
    availability: { search: input => search(storage, options, input) },
    bookings: {
      create: command('create'), reschedule: command('reschedule'),
      confirm: command('confirm'), cancel: command('cancel'),
    },
    holds: { create: command('hold'), release: command('release'), convert: command('convert') },
  }
}
