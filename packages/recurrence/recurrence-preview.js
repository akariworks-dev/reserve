import {
  addDaysToDayKey, combineDayKeyAndTime, isValidDayKey, isValidTimezone,
} from '@akariworks/reserve/series-support'

export class SeriesRuleError extends RangeError {}

function requireRule(valid, reason) {
  if (!valid) throw new SeriesRuleError(reason)
}

export function previewSeries({
  first, time, timeZone, frequency, count, interval = 1, fold = 'earlier', exclude = [],
}) {
  requireRule(typeof first === 'string' && isValidDayKey(first) && first >= '0100-01-01', 'first')
  requireRule(typeof time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(time), 'time')
  requireRule(typeof timeZone === 'string' && !/^[+-]/.test(timeZone) && isValidTimezone(timeZone), 'timeZone')
  requireRule(['daily', 'weekly'].includes(frequency), 'frequency')
  requireRule(['earlier', 'later'].includes(fold), 'fold')
  requireRule(Number.isInteger(count) && count > 0 && count <= 100, 'count')
  requireRule(Number.isInteger(interval) && interval > 0, 'interval')
  const days = interval * (frequency === 'weekly' ? 7 : 1)
  requireRule(days <= 365 && days * (count - 1) <= 365, 'interval')
  requireRule(Array.isArray(exclude) && exclude.length < count, 'exclude')
  const skipped = new Set(exclude)
  requireRule(skipped.size === exclude.length, 'duplicate exclusion')

  const local = new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  })
  const slots = []
  for (let index = 0; index < count; index++) {
    const day = addDaysToDayKey(first, index * days)
    requireRule(isValidDayKey(day), 'date overflow')
    if (skipped.delete(day)) continue
    const instant = combineDayKeyAndTime(day, time, timeZone, fold)
    // The shift resolver can normalize a missing wall time. A visit must not silently move.
    const parts = Object.fromEntries(local.formatToParts(instant).map(p => [p.type, p.value]))
    const resolved = [parts.year.padStart(4, '0'), parts.month, parts.day].join('-')
    requireRule(resolved === day && parts.hour + ':' + parts.minute === time, 'invalid local start ' + day)
    slots.push({ index, day, startTime: instant.toISOString() })
  }
  requireRule(!skipped.size, 'unknown exclusion')
  return slots
}
