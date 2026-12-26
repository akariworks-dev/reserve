import type { SeriesRule, SeriesSlot } from '@akariworks/reserve-contracts/series'
import { validateSeriesRuleFields } from '@akariworks/reserve-contracts/series'
import { requireThat, ReservationError } from '@akariworks/reserve-contracts'
import {
  addDaysToDayKey, isValidDayKey, isValidTimezone,
} from '@akariworks/reserve/series-support'
import { timePattern } from './inputs.js'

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
  return typeof value === 'string' && timePattern.test(value)
}

export function validFold(value: unknown) {
  return value === 'earlier' || value === 'later'
}

// A move keeps the original index, even for a suffix with skipped visits.
export function localStartResolver(timeZone: string, time: string, fold: SeriesRule['fold']) {
  const wall = Temporal.PlainTime.from(time)
  return (day: string, index: number) => {
    requireRule(isValidDayKey(day) && day >= '0100-01-01', 'date overflow', index)
    const local = Temporal.PlainDate.from(day).toPlainDateTime(wall)
    const zoned = local.toZonedDateTime(timeZone, { disambiguation: fold ?? 'earlier' })
    // Visits must retain the requested wall time, even when schedules normalize a gap.
    requireRule(local.equals(zoned.toPlainDateTime()), 'invalid local start ' + day, index)
    const start = zoned.toInstant().toString({ fractionalSecondDigits: 3 })
    requireRule(!start.startsWith('+'), 'date overflow', index)
    return start
  }
}

// Keep replay intent independent of the installed time zone database.
export function normalizeRule(rule: SeriesRule): Required<SeriesRule> {
  validateSeriesRuleFields(rule)
  const { interval = 1, fold = 'earlier', exclude = [] } = rule
  requireThat(Array.isArray(exclude) && exclude.length < 100, 'invalid_exclusions')
  const dates = [...exclude]
  requireThat(dates.every(day => typeof day === 'string'), 'invalid_exclusions')
  return { ...rule, interval, fold, exclude: dates.sort() }
}

export function previewSeries(rule: SeriesRule): SeriesSlot[] {
  return expandSeries(normalizeRule(rule))
}

export function expandSeries(rule: Required<SeriesRule>): SeriesSlot[] {
  const { first, time, timeZone, frequency, count, interval, fold, exclude } = rule
  requireRule(typeof first === 'string' && isValidDayKey(first) && first >= '0100-01-01', 'first')
  requireRule(validTime(time), 'time')
  requireRule(typeof timeZone === 'string' && !/^[+-]/.test(timeZone) && isValidTimezone(timeZone), 'timeZone')
  requireRule(['daily', 'weekly'].includes(frequency), 'frequency')
  requireRule(validFold(fold), 'fold')
  requireRule(Number.isInteger(count) && count > 0 && count <= 100, 'count')
  requireRule(Number.isInteger(interval) && interval > 0, 'interval')
  const days = interval * (frequency === 'weekly' ? 7 : 1)
  requireRule(days <= 365 && days * (count - 1) <= 365, 'interval')
  requireRule(exclude.length < count, 'exclude')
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
