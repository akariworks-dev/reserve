import type { DayOfWeek } from '../domain/model.js'

import {
  combineDayKeyAndTime,
  dateFieldToDayKey,
  getDayKeyInTimezone,
  getDayOfWeekFromDayKey,
} from './timezoneUtils.js'

/**
 * Check if a calendar day is an exception day in the schedule.
 * Supports range exceptions via optional endDate (inclusive on both ends).
 * `date` may be a Date instant (keyed in `timeZone`) or a YYYY-MM-DD day key.
 * The exception's own `date`/`endDate` are date-only fields and resolve by
 * their UTC calendar date (see `dateFieldToDayKey`), never in `timeZone`.
 */
export function isExceptionDate(
  date: Date | string,
  exceptions: Array<{ date: string; endDate?: string }>,
  timeZone: string = 'UTC',
): boolean {
  const target = typeof date === 'string' ? date : getDayKeyInTimezone(date, timeZone)
  return exceptions.some((exc) => {
    const start = dateFieldToDayKey(exc.date)
    const end = exc.endDate ? dateFieldToDayKey(exc.endDate) : start
    return start !== '' && target >= start && target <= end
  })
}

type RecurringSlot = {
  day: DayOfWeek
  endTime: string
  startTime: string
}

type ManualSlot = {
  date: string
  endTime: string
  startTime: string
}

export type Schedule = {
  active?: boolean
  exceptions?: Array<{ date: string; endDate?: string; reason?: string; type?: string }>
  id?: number | string
  manualSlots?: ManualSlot[]
  recurringSlots?: RecurringSlot[]
  scheduleType: 'manual' | 'recurring'
}

type TimeRange = {
  end: Date
  start: Date
}

/**
 * Resolve a schedule to concrete available time ranges for a calendar day.
 * `date` may be a Date instant (keyed in `timeZone`) or a YYYY-MM-DD day key.
 * All wall-clock times (HH:mm) are interpreted in `timeZone`.
 */
export function resolveScheduleForDate(
  schedule: Schedule,
  date: Date | string,
  timeZone: string = 'UTC',
  clockTimes?: Map<string, number>,
): TimeRange[] {
  if (schedule.active === false) {
    return []
  }

  const dayKey = typeof date === 'string' ? date : getDayKeyInTimezone(date, timeZone)

  const exceptions = schedule.exceptions ?? []
  if (isExceptionDate(dayKey, exceptions, timeZone)) {
    return []
  }

  const ranges: TimeRange[] = []

  // Reuse conversions across resources in one snapshot. Never share Date
  // objects, or confuse the two occurrences of a repeated local time.
  function resolveTime(time: string, occurrence: 'earlier' | 'later') {
    if (!clockTimes) {
      return combineDayKeyAndTime(dayKey, time, timeZone, occurrence)
    }
    const key = `${timeZone}|${dayKey}|${time}|${occurrence}`
    const cached = clockTimes.get(key)
    if (cached !== undefined) {
      return new Date(cached)
    }
    const dateTime = combineDayKeyAndTime(dayKey, time, timeZone, occurrence)
    clockTimes.set(key, dateTime.getTime())
    return dateTime
  }

  function addShift({ endTime, startTime }: ManualSlot | RecurringSlot) {
    const start = resolveTime(startTime, 'earlier')
    const end = resolveTime(endTime, 'later')
    // A repeated hour must not turn a zero-length or reversed shift into an opening.
    // A skipped calendar date must not borrow a shift from another day.
    if (startTime < endTime && start < end && getDayKeyInTimezone(start, timeZone) === dayKey) {
      ranges.push({ end, start })
    }
  }

  if (schedule.scheduleType === 'recurring') {
    const slots = schedule.recurringSlots ?? []
    const dayOfWeek = getDayOfWeekFromDayKey(dayKey)
    for (const slot of slots) {
      if (slot.day === dayOfWeek) {
        addShift(slot)
      }
    }
  } else if (schedule.scheduleType === 'manual') {
    const slots = schedule.manualSlots ?? []
    for (const slot of slots) {
      const slotDayKey = dateFieldToDayKey(slot.date)
      if (slotDayKey === dayKey) {
        addShift(slot)
      }
    }
  }

  return ranges
}
