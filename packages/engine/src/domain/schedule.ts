import type { DayOfWeek } from './model.js'

import {
  combineDayKeyAndTime,
  dateFieldToDayKey,
  getDayKeyInTimezone,
  getDayOfWeekFromDayKey,
} from '../utilities/timezoneUtils.js'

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

type Range = { end: Date; start: Date }

/** Merge overlapping or touching ranges so a window can span two schedules. */
function mergeRanges(ranges: Range[]): Range[] {
  ranges.sort((a, b) => a.start.getTime() - b.start.getTime())
  const out: Range[] = []
  for (const r of ranges) {
    const last = out[out.length - 1]
    if (last && r.start.getTime() <= last.end.getTime()) {
      if (r.end > last.end) {
        last.end = r.end
      }
    } else {
      out.push(r)
    }
  }
  return out
}

export function resolveResourceDay(
  schedules: Schedule[],
  dayKey: string,
  timeZone: string,
  clockTimes = new Map<string, number>(),
) {
  const active = schedules.filter(schedule => schedule.active !== false)
  const ranges: Range[] = []
  // One exception closes the resource across every active schedule.
  // Stored dates use UTC calendar fields, even for a non-UTC resource.
  for (const schedule of active) {
    for (const exception of schedule.exceptions ?? []) {
      const start = dateFieldToDayKey(exception.date)
      const end = exception.endDate ? dateFieldToDayKey(exception.endDate) : start
      if (start && start <= dayKey && dayKey <= end) {
        return { constrained: true, exception, scheduleId: schedule.id, windows: ranges }
      }
    }
  }

  // Reuse conversions across resources in one snapshot. Never share Date
  // objects, or confuse the two occurrences of a repeated local time.
  function resolveTime(time: string, occurrence: 'earlier' | 'later') {
    const key = `${timeZone}|${dayKey}|${time}|${occurrence}`
    const cached = clockTimes.get(key)
    if (cached !== undefined) {
      return new Date(cached)
    }
    const dateTime = combineDayKeyAndTime(dayKey, time, timeZone, occurrence)
    // Only cache starts on their actual local date. A skipped day cannot borrow a shift.
    if (occurrence === 'earlier' && getDayKeyInTimezone(dateTime, timeZone) !== dayKey) return
    clockTimes.set(key, dateTime.getTime())
    return dateTime
  }

  function addShift({ endTime, startTime }: ManualSlot | RecurringSlot) {
    const start = resolveTime(startTime, 'earlier')
    const end = resolveTime(endTime, 'later')
    // A repeated hour must not turn a zero-length or reversed shift into an opening.
    if (start && end && startTime < endTime && start < end) {
      ranges.push({ end, start })
    }
  }

  let weekday: DayOfWeek | undefined
  for (const schedule of active) {
    if (schedule.scheduleType === 'recurring') {
      weekday ??= getDayOfWeekFromDayKey(dayKey)
      for (const slot of schedule.recurringSlots ?? []) {
        if (slot.day === weekday) addShift(slot)
      }
    } else if (schedule.scheduleType === 'manual') {
      for (const slot of schedule.manualSlots ?? []) {
        if (dateFieldToDayKey(slot.date) === dayKey) addShift(slot)
      }
    }
  }
  return { constrained: active.length > 0, windows: mergeRanges(ranges) }
}
