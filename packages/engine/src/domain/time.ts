import { MINUTE_MS } from './units.js'
import type { DurationType } from './model.js'

import type { TimeWindow } from '../plan.js'
import { addMinutes } from '../utilities/slotUtils.js'
import { endOfDayInTimezone } from '../utilities/timezoneUtils.js'

// Instants have millisecond precision. Pending visits expiring at start need a future start.
export function firstBookableMs(now: number, pendingUntil: 'start' | 'end') {
  return pendingUntil === 'start' ? now + 1 : now
}

export function meetsNotice(start: number, now: number, minutes: number) {
  return minutes === 0 || start - now >= minutes * MINUTE_MS
}

// Expansion emits adjacent rows for each group and its required pools.
// Stored rows can be in any order, with or without step IDs.
export function earliestStart(rows: readonly { startTime: string }[], epoch = Date.parse) {
  let first = Infinity
  let previous: string | undefined
  for (const { startTime } of rows) {
    if (previous === undefined || startTime !== previous) first = Math.min(first, epoch(startTime))
    previous = startTime
  }
  return first
}

// Scope to one decision. Only ISO endpoints are shared, never the decision clock.
export function visitEpoch() {
  const times = new Map<string, number>()
  return (iso: string) => {
    const cached = times.get(iso)
    if (cached !== undefined) return cached
    const value = Date.parse(iso)
    times.set(iso, value)
    return value
  }
}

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

// Align elapsed milliseconds to the shift, including across a repeated hour.
export function gridStart(anchor: number, earliest: number, step: number) {
  return earliest <= anchor ? anchor : anchor + Math.ceil((earliest - anchor) / step) * step
}

export type Seek = (start: number, limit: number) => number

/** A full-day service has one candidate per shift. Flexible offers advertise the minimum. */
export function* candidates(
  ranges: TimeWindow[],
  durationType: DurationType,
  duration: number,
  timeZone: string,
  stepMinutes?: number,
  earliest = -Infinity,
  seek?: Seek,
): Generator<TimeWindow, void, number | undefined> {
  const stepMs = slotStep(duration, stepMinutes) * MINUTE_MS
  const durationMs = duration * MINUTE_MS
  if (durationType !== 'full-day' && (!Number.isFinite(stepMs) || stepMs < 1)) {
    throw new RangeError('Service duration must be positive')
  }
  function firstOnGrid(start: number, limit: number) {
    start = gridStart(start, earliest, stepMs)
    return seek && start + durationMs + stepMs <= limit ? seek(start, limit) : start
  }
  for (const range of ranges) {
    const limit = range.end
    if (limit <= earliest) continue
    let start = range.start
    if (durationType === 'full-day') {
      if (start >= earliest && start < limit) {
        yield { start, end: endOfDayInTimezone(new Date(start), timeZone).getTime() }
      }
      continue
    }
    start = firstOnGrid(start, limit)
    while (start + durationMs <= limit) {
      const resume = yield { start, end: start + durationMs }
      // A root cursor may advance past an empty dependency window. Carry
      // its bound into later shifts while preserving each shift's own grid.
      if (resume !== undefined && resume > start) {
        earliest = resume
        start = firstOnGrid(start, limit)
      } else {
        start += stepMs
      }
    }
  }
}
