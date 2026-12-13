import type { DurationType } from './model.js'

import { addMinutes } from '../utilities/slotUtils.js'
import { endOfDayInTimezone } from '../utilities/timezoneUtils.js'

export function computeEndTime(params: {
  durationType: DurationType
  endTime?: Date
  serviceDuration: number
  startTime: Date
  timeZone?: string
}): { durationMinutes: number; endTime: Date } {
  const { durationType, serviceDuration, startTime } = params

  if (durationType === 'full-day') {
    const end = endOfDayInTimezone(startTime, params.timeZone ?? 'UTC')
    const durationMinutes = Math.round((end.getTime() - startTime.getTime()) / 60_000)
    return { durationMinutes, endTime: end }
  }

  if (durationType === 'flexible' && params.endTime) {
    const durationMinutes = Math.round((params.endTime.getTime() - startTime.getTime()) / 60_000)
    return { durationMinutes, endTime: params.endTime }
  }

  // fixed duration (default)
  const endTime = addMinutes(startTime, serviceDuration)
  return { durationMinutes: serviceDuration, endTime }
}

export function slotStep(duration: number, stepMinutes?: number) {
  return stepMinutes ?? Math.min(duration, 15)
}

/** A full-day service has one candidate per shift. Flexible offers advertise the minimum. */
export function* candidates(
  ranges: Array<{ end: Date; start: Date }>,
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
      const { endTime: end } = computeEndTime({
        durationType,
        serviceDuration: duration,
        startTime: start,
        timeZone,
      })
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
