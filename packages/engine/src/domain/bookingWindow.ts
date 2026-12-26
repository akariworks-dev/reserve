import type { BookingPolicy } from '../extensions.js'

// The registry copies policy objects but retains the original callback. A
// custom policy with the same code must never inherit a scheduling bound.
const notice = new WeakMap<BookingPolicy['allows'], number>()

export function noticeCutoff(policies: readonly BookingPolicy[], now: number) {
  let earliest = now
  for (const { allows } of policies) {
    const ms = notice.get(allows)
    if (ms !== undefined) earliest = Math.max(earliest, now + ms)
  }
  return earliest
}

// Both boundaries use elapsed minutes, including across time zone changes.
export function withinWindow(startMs: number, nowMs: number, minimum: number, maximum?: number) {
  const minutes = (startMs - nowMs) / 60_000
  return minutes >= minimum && (maximum === undefined || minutes <= maximum)
}

/** Enforce a minimum lead time and optional rolling horizon on every stage. */
export function bookingWindowPolicy({
  maximumAdvanceMinutes,
  minimumNoticeMinutes = 0,
}: {
  maximumAdvanceMinutes?: number
  minimumNoticeMinutes?: number
}): BookingPolicy {
  if (
    !Number.isSafeInteger(minimumNoticeMinutes) ||
    minimumNoticeMinutes < 0 ||
    (maximumAdvanceMinutes !== undefined &&
      (!Number.isSafeInteger(maximumAdvanceMinutes) ||
        maximumAdvanceMinutes < minimumNoticeMinutes))
  ) {
    throw new RangeError('Invalid booking window in minutes')
  }
  const policy: BookingPolicy = {
    allows: ({ allocations, nowMs }) =>
      allocations.every(({ startMs }) => {
        return withinWindow(startMs, nowMs, minimumNoticeMinutes, maximumAdvanceMinutes)
      }),
    // The notice comparison allows equality. Expiry is exclusive.
    holdUntil: (firstStartMs) => firstStartMs - minimumNoticeMinutes * 60000 + 1,
    code: 'booking_window',
  }
  if (minimumNoticeMinutes) notice.set(policy.allows, minimumNoticeMinutes * 60_000)
  return policy
}
