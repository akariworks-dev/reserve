import { definePlugin, type BookingPolicy, type ReservePlugin } from '@akariworks/reserve/extensions'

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
  return {
    allows: ({ allocations, nowMs }) =>
      allocations.every(({ startTime }) => {
        const minutes = (Date.parse(startTime) - nowMs) / 60000
        return (
          minutes >= minimumNoticeMinutes &&
          (maximumAdvanceMinutes === undefined || minutes <= maximumAdvanceMinutes)
        )
      }),
    // The notice comparison allows equality. Expiry is exclusive.
    holdUntil: (firstStartMs) => firstStartMs - minimumNoticeMinutes * 60000 + 1,
    code: 'booking_window',
  }
}

export function bookingWindow(options: Parameters<typeof bookingWindowPolicy>[0]): ReservePlugin {
  return definePlugin({ name: 'booking-window', policies: [bookingWindowPolicy(options)] })
}
