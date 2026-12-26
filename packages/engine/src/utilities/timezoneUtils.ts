import type { DayOfWeek } from '../domain/model.js'

const DAY_BY_UTC_INDEX: DayOfWeek[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']

export const DAY_KEY_RE = /^\d{4}-\d{2}-\d{2}$/u

const TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/

/** Date-only fields may be encoded as UTC instants. Preserve their UTC date
 * even in a business zone west of UTC. Invalid dates match no schedule. */
export function dateFieldToDayKey(value: Date | string): string {
  if (typeof value === 'string' && DAY_KEY_RE.test(value)) {
    return value
  }
  const d = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(d.getTime())) {
    return ''
  }
  return d.toISOString().slice(0, 10)
}

/**
 * True when the string is a real calendar date in YYYY-MM-DD form
 * (round-trip check rejects shape-valid impossibilities like 2026-02-30).
 */
export function isValidDayKey(dayKey: string): boolean {
  if (!DAY_KEY_RE.test(dayKey)) {
    return false
  }
  try {
    return Temporal.PlainDate.from(dayKey).toString() === dayKey
  } catch {
    return false
  }
}

/**
 * True when the given string is a usable IANA timezone name. Non-throwing
 * counterpart to {@link validateTimezone}; an empty/nullish value is not valid.
 */
export function isValidTimezone(timeZone: null | string | undefined): timeZone is string {
  if (!timeZone) {
    return false
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone })
    return true
  } catch {
    return false
  }
}

/**
 * Throws when the given string is not a valid IANA timezone name.
 */
export function validateTimezone(timeZone: string): void {
  if (!isValidTimezone(timeZone)) {
    throw new Error(
      `Invalid timezone "${String(timeZone)}" — use an IANA name like 'Europe/Paris' or 'UTC'`,
    )
  }
}

export function utcDayKey(iso: string): string {
  // Extended years can move the date separator.
  return iso.slice(0, iso.indexOf('T'))
}

export function getDayKeyInTimezone(date: Date, timeZone: string): string {
  return timeZone === 'UTC' ? utcDayKey(date.toISOString()) : localDayKey(date.getTime(), timeZone)
}

export function localDayKey(time: number, timeZone: string): string {
  return Temporal.Instant.fromEpochMilliseconds(time).toZonedDateTimeISO(timeZone).toPlainDate().toString()
}

export function getDayOfWeekFromDayKey(dayKey: string): DayOfWeek {
  if (!DAY_KEY_RE.test(dayKey)) throw new Error(`Invalid day key "${dayKey}" — expected YYYY-MM-DD`)
  return DAY_BY_UTC_INDEX[Temporal.PlainDate.from(dayKey).dayOfWeek % 7]
}

// Preserve the two offset lookups used by existing schedules for missing wall
// times. A gap at midnight must never shorten the preceding occupancy read.
function scheduleGap(local: Temporal.PlainDateTime, dayKey: string, timeZone: string): Date {
  const guess = local.toZonedDateTime('UTC').epochMilliseconds
  const offset = (ms: number) =>
    Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(timeZone).offsetNanoseconds / 1_000_000
  const resolved = new Date(guess - offset(guess - offset(guess)))
  return getDayKeyInTimezone(resolved, timeZone) < dayKey
    ? new Date(local.toZonedDateTime(timeZone, { disambiguation: 'later' }).epochMilliseconds)
    : resolved
}

/**
 * The UTC instant of wall-clock `HH:mm` on calendar day `dayKey` in `timeZone`.
 * When clocks turn back, the same local time can name two instants.
 * Pick the requested occurrence only when both offsets actually apply.
 */
export function combineDayKeyAndTime(
  dayKey: string,
  time: string,
  timeZone: string,
  occurrence: 'earlier' | 'later' = 'earlier',
): Date {
  if (!DAY_KEY_RE.test(dayKey)) {
    throw new Error(`Invalid day key "${dayKey}" — expected YYYY-MM-DD`)
  }
  if (!TIME_RE.test(time)) {
    throw new Error(`Invalid time "${time}" — expected HH:mm`)
  }
  const local = Temporal.PlainDateTime.from(`${dayKey}T${time}`)
  const zoned = local.toZonedDateTime(timeZone, { disambiguation: occurrence })
  if (!local.equals(zoned.toPlainDateTime())) return scheduleGap(local, dayKey, timeZone)
  return new Date(zoned.epochMilliseconds)
}

// A rollback just after midnight can return to the preceding date. In that
// case only, its remaining appointments extend to the second midnight.
export function rangeEndMs(to: string, timeZone: string) {
  const first = combineDayKeyAndTime(to, '00:00', timeZone).getTime()
  if (timeZone === 'UTC') return first
  const last = combineDayKeyAndTime(to, '00:00', timeZone, 'later').getTime()
  return last > first && localDayKey(last - 1, timeZone) < to ? last : first
}

/**
 * Instant of 23:59:59.999 (in `timeZone`) on the day containing `date`.
 */
export function endOfDayInTimezone(date: Date, timeZone: string): Date {
  const dayKey = getDayKeyInTimezone(date, timeZone)
  const lastMinute = combineDayKeyAndTime(dayKey, '23:59', timeZone, 'later')
  return new Date(lastMinute.getTime() + 59_999)
}

/**
 * Pure calendar arithmetic on day keys — DST-proof day iteration.
 */
export function addDaysToDayKey(dayKey: string, days: number): string {
  if (!DAY_KEY_RE.test(dayKey)) {
    throw new Error(`Invalid day key "${dayKey}" — expected YYYY-MM-DD`)
  }
  return Temporal.PlainDate.from(dayKey).add({ days }).toString()
}
