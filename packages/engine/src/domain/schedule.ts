import type { TimeWindow } from '../plan.js'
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

/** Merge overlapping or touching ranges so a window can span two schedules. */
function mergeRanges(ranges: TimeWindow[]): TimeWindow[] {
  ranges.sort((a, b) => a.start - b.start)
  const out: TimeWindow[] = []
  for (const r of ranges) {
    const last = out[out.length - 1]
    if (last && r.start <= last.end) {
      if (r.end > last.end) {
        last.end = r.end
      }
    } else {
      out.push(r)
    }
  }
  return out
}

type CalendarDay = {
  weekday?: DayOfWeek
  earlier: Map<string, number>
  later: Map<string, number>
}

// One timezone per decision snapshot. Identical wall times may denote two
// different instants during a fall-back transition.
export function calendarContext(timeZone: string) {
  const days = new Map<string, CalendarDay>()
  const createDay = (): CalendarDay => ({ earlier: new Map(), later: new Map() })
  return { timeZone, day: (date: string) => days.getOrInsertComputed(date, createDay) }
}

export function resolveResourceDay(
  schedules: Schedule[],
  dayKey: string,
  calendar: ReturnType<typeof calendarContext>,
) {
  const active = schedules.filter(schedule => schedule.active !== false)
  const ranges: TimeWindow[] = []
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

  const { timeZone } = calendar
  const day = calendar.day(dayKey)
  function resolveTime(time: string, occurrence: 'earlier' | 'later') {
    const times = day[occurrence]
    const cached = times.get(time)
    if (cached !== undefined) return cached
    const dateTime = combineDayKeyAndTime(dayKey, time, timeZone, occurrence)
    // Only cache starts on their actual local date. A skipped day cannot borrow a shift.
    if (occurrence === 'earlier' && getDayKeyInTimezone(dateTime, timeZone) !== dayKey) return
    const instant = dateTime.getTime()
    times.set(time, instant)
    return instant
  }

  function addShift({ endTime, startTime }: ManualSlot | RecurringSlot) {
    const start = resolveTime(startTime, 'earlier')
    const end = resolveTime(endTime, 'later')
    // A repeated hour must not turn a zero-length or reversed shift into an opening.
    if (start !== undefined && end !== undefined && startTime < endTime && start < end) {
      ranges.push({ end, start })
    }
  }

  for (const schedule of active) {
    if (schedule.scheduleType === 'recurring') {
      day.weekday ??= getDayOfWeekFromDayKey(dayKey)
      for (const slot of schedule.recurringSlots ?? []) {
        if (slot.day === day.weekday) addShift(slot)
      }
    } else if (schedule.scheduleType === 'manual') {
      for (const slot of schedule.manualSlots ?? []) {
        if (dateFieldToDayKey(slot.date) === dayKey) addShift(slot)
      }
    }
  }
  return { constrained: active.length > 0, windows: mergeRanges(ranges) }
}
