import type { Schedule } from '../utilities/scheduleUtils.js'

import { isExceptionDate, resolveScheduleForDate } from '../utilities/scheduleUtils.js'

type Range = { end: Date; start: Date }

/** Merge overlapping or touching ranges so a window can span two schedules. */
export function mergeRanges(ranges: Range[]): Range[] {
  const sorted = [...ranges].sort((a, b) => a.start.getTime() - b.start.getTime())
  const out: Range[] = []
  for (const r of sorted) {
    const last = out[out.length - 1]
    if (last && r.start.getTime() <= last.end.getTime()) {
      if (r.end > last.end) {
        last.end = r.end
      }
    } else {
      out.push({ end: r.end, start: r.start })
    }
  }
  return out
}

export function resolveResourceDay(
  schedules: Schedule[],
  date: Date | string,
  timeZone: string,
  clockTimes?: Map<string, number>,
) {
  const active = schedules.filter((s) => s.active !== false)
  for (const schedule of active) {
    const exception = schedule.exceptions?.find((ex) => isExceptionDate(date, [ex], timeZone))
    if (exception) {
      return { constrained: true, exception, scheduleId: schedule.id, windows: [] as Range[] }
    }
  }
  return {
    constrained: active.length > 0,
    windows: mergeRanges(
      active.flatMap((s) => resolveScheduleForDate(s, date, timeZone, clockTimes)),
    ),
  }
}

export function permitsWindow(
  schedules: Schedule[],
  start: Date,
  end: Date | undefined,
  fullDay: boolean,
  zone: string,
) {
  const day = resolveResourceDay(schedules, start, zone)
  return (
    !day.constrained ||
    day.windows.some((r) => start >= r.start && start < r.end && (fullDay || !end || end <= r.end))
  )
}
