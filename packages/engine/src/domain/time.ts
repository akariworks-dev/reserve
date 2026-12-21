import type { DurationType } from './model.js'

import { addMinutes, type Interval } from '../utilities/slotUtils.js'
import { endOfDayInTimezone } from '../utilities/timezoneUtils.js'

// Searches advertise the minimum flexible duration. Exact visits supply their own end.
export function computeEndTime(
  start: Date, type: DurationType, duration: number, timeZone: string, end?: Date,
): Date {
  if (type === 'full-day') return endOfDayInTimezone(start, timeZone)
  if (type === 'flexible' && end) return end
  return addMinutes(start, duration)
}

export function slotStep(duration: number, stepMinutes?: number) {
  return stepMinutes ?? Math.min(duration, 15)
}

/** A full-day service has one candidate per shift. Flexible offers advertise the minimum. */
export function* candidates(
  ranges: Interval[],
  durationType: DurationType,
  duration: number,
  timeZone: string,
  stepMinutes?: number,
  earliest = -Infinity,
) {
  const step = slotStep(duration, stepMinutes)
  if (durationType !== 'full-day' && (!Number.isFinite(step) || step * 60_000 < 1)) {
    throw new RangeError('Service duration must be positive')
  }
  for (const range of ranges) {
    if (range.end.getTime() <= earliest) continue
    let initial = range.start
    if (initial.getTime() < earliest) {
      if (durationType === 'full-day') continue
      // Advance by whole grid steps, including across a repeated wall hour.
      const skip = Math.ceil((earliest - initial.getTime()) / (step * 60_000))
      initial = addMinutes(initial, skip * step)
    }
    for (let start = initial; start < range.end; start = addMinutes(start, step)) {
      const end = computeEndTime(start, durationType, duration, timeZone)
      if (durationType !== 'full-day' && end > range.end) {
        break
      }
      yield { end, start }
      if (durationType === 'full-day') {
        break
      }
    }
  }
}
