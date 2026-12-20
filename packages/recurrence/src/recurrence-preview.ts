import type { SeriesRule, SeriesSlot } from '@akariworks/reserve-contracts/series'
import { ReservationError } from '@akariworks/reserve-contracts'
import {
  addDaysToDayKey, combineDayKeyAndTime, isValidDayKey, isValidTimezone,
} from '@akariworks/reserve/series-support'

export class SeriesRuleError extends RangeError {
  declare occurrence?: number

  constructor(reason: string, index?: number) {
    super(reason)
    if (index !== undefined) this.occurrence = index
  }

  toReservationError() {
    const error = new ReservationError('invalid_rule', 400)
    if (this.occurrence !== undefined) Object.assign(error, { occurrence: this.occurrence })
    return error
  }
}

function requireRule(valid: unknown, reason: string, index?: number) {
  if (!valid) throw new SeriesRuleError(reason, index)
}

export function validTime(value: unknown) {
  return typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)
}

export function validFold(value: unknown) {
  return value === 'earlier' || value === 'later'
}

// A move keeps the original index, even for a suffix with skipped visits.
// Reuse the formatter across all destinations within this operation.
export function localStartResolver(timeZone: string, time: string, fold: SeriesRule['fold']) {
  const local = new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  })
  return (day: string, index: number) => {
    requireRule(isValidDayKey(day) && day >= '0100-01-01', 'date overflow', index)
    const instant = combineDayKeyAndTime(day, time, timeZone, fold)
    // The shift resolver can normalize a missing wall time. A visit must not silently move.
    const parts = Object.fromEntries(local.formatToParts(instant).map(p => [p.type, p.value]))
    const resolved = [parts.year.padStart(4, '0'), parts.month, parts.day].join('-')
    requireRule(resolved === day && parts.hour + ':' + parts.minute === time, 'invalid local start ' + day, index)
    // The booking protocol accepts only four-digit UTC years.
    requireRule(instant.getUTCFullYear() <= 9999, 'date overflow', index)
    return instant.toISOString()
  }
}

export function previewSeries(rule: SeriesRule): SeriesSlot[] {
  const { first, time, timeZone, frequency, count, interval = 1, fold = 'earlier', exclude = [] } = rule
  requireRule(typeof first === 'string' && isValidDayKey(first) && first >= '0100-01-01', 'first')
  requireRule(validTime(time), 'time')
  requireRule(typeof timeZone === 'string' && !/^[+-]/.test(timeZone) && isValidTimezone(timeZone), 'timeZone')
  requireRule(['daily', 'weekly'].includes(frequency), 'frequency')
  requireRule(validFold(fold), 'fold')
  requireRule(Number.isInteger(count) && count > 0 && count <= 100, 'count')
  requireRule(Number.isInteger(interval) && interval > 0, 'interval')
  const days = interval * (frequency === 'weekly' ? 7 : 1)
  requireRule(days <= 365 && days * (count - 1) <= 365, 'interval')
  requireRule(Array.isArray(exclude) && exclude.length < count, 'exclude')
  const skipped = new Set(exclude)
  requireRule(skipped.size === exclude.length, 'duplicate exclusion')

  const resolve = localStartResolver(timeZone, time, fold)
  const slots = []
  for (let index = 0; index < count; index++) {
    const day = addDaysToDayKey(first, index * days)
    if (skipped.delete(day)) {
      requireRule(isValidDayKey(day), 'date overflow', index)
      continue
    }
    slots.push({ index, day, startTime: resolve(day, index) })
  }
  requireRule(!skipped.size, 'unknown exclusion')
  return slots
}
