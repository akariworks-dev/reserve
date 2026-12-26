import { requireThat } from '@akariworks/reserve-contracts'

export const MINUTE_MS = 60_000
// Elapsed time only. Local calendar days may be shorter or longer.
export const DAY_MS = 24 * 60 * MINUTE_MS

// ECMAScript Date accepts at most 100 million days on either side of the epoch.
export const MAX_EPOCH_MS = 100_000_000 * DAY_MS

export function isEpochMs(value: number) {
  return Number.isSafeInteger(value) && Math.abs(value) <= MAX_EPOCH_MS
}

export function clockTime(value: number) {
  requireThat(isEpochMs(value), 'invalid_clock')
  return value
}
