import type { HoldRequest, ReservationStage } from '../contracts.js'

import {
  addDaysToDayKey,
  combineDayKeyAndTime,
  getDayKeyInTimezone,
  isValidDayKey,
} from '../utilities/timezoneUtils.js'

type Party = Pick<ReservationStage, 'guestCount' | 'resource' | 'service'>
type WallTime = { date: string; time: string }

function party(input: Party): Party {
  const { guestCount = 1, resource, service } = input
  if (!Number.isSafeInteger(guestCount) || guestCount < 1) {
    throw new RangeError('Invalid guest count')
  }
  return { guestCount, resource, service }
}

function local({ date, time }: WallTime, zone: string) {
  if (!isValidDayKey(date)) {
    throw new RangeError('Invalid calendar date')
  }
  const instant = combineDayKeyAndTime(date, time, zone)
  const clock = new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    hourCycle: 'h23',
    minute: '2-digit',
    timeZone: zone,
  })
  if (getDayKeyInTimezone(instant, zone) !== date || clock.format(instant) !== time) {
    throw new RangeError('Local time does not exist in this timezone')
  }
  return instant
}

/** Use the actual check-in and checkout clocks. A night need not be 24 hours. */
export function planStay(
  input: { arrival: WallTime; departure: WallTime; timeZone: string } & Party,
): ReservationStage {
  const start = local(input.arrival, input.timeZone)
  const end = local(input.departure, input.timeZone)
  if (input.departure.date <= input.arrival.date || end <= start) {
    throw new RangeError('Checkout must be on a later day')
  }
  return { ...party(input), endTime: end.toISOString(), startTime: start.toISOString() }
}

/** Rental duration measures elapsed time. The server must use a flexible service. */
export function planRental(
  input: { durationMinutes: number; start: Date } & Party,
): ReservationStage {
  const { durationMinutes, start } = input
  if (!Number.isSafeInteger(durationMinutes) || durationMinutes < 1) {
    throw new RangeError('Invalid duration')
  }
  return {
    ...party(input),
    endTime: new Date(start.getTime() + durationMinutes * 60000).toISOString(),
    startTime: start.toISOString(),
  }
}

/** Explicitly include the primary so a disjoint series has no implicit long
 * allocation. The server applies maxPublicItems and validates every stage. */
export function planSeries(
  input: {
    count: number
    durationMinutes: number
    everyDays: number
    first: WallTime
    timeZone: string
  } & Party,
): HoldRequest {
  const { count, everyDays, first, timeZone } = input
  if (!isValidDayKey(first.date)) {
    throw new RangeError('Invalid first day')
  }
  if (
    !Number.isSafeInteger(count) ||
    count < 1 ||
    count > 366 ||
    !Number.isSafeInteger(everyDays) ||
    everyDays < 1
  ) {
    throw new RangeError('Invalid repetition')
  }
  const items = Array.from({ length: count }, (_, index) => {
    const date = addDaysToDayKey(first.date, index * everyDays)
    return planRental({ ...input, start: local({ date, time: first.time }, timeZone) })
  })
  return { ...items[0], items }
}
