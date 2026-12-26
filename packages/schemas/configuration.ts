import * as S from 'effect/Schema'

const integer = (minimum: number, maximum = Number.MAX_SAFE_INTEGER) =>
  S.Int.check(S.isBetween({ minimum, maximum }))
const positive = integer(1)
const minutes = integer(1, 1440)
const nonnegative = integer(0)

export const settings = S.Struct({
  slotStepMinutes: S.optionalKey(minutes),
  pendingUntil: S.optionalKey(S.Literals(['start', 'end'])),
  rescheduleStatus: S.optionalKey(S.Literals(['preserve', 'pending'])),
  pendingMs: S.optionalKey(positive),
  holdMs: S.optionalKey(positive),
  maxFlexibleDuration: S.optionalKey(minutes),
})
export const calendar = S.Struct({
  // The Unicode pattern also exports to JSON Schema. JS limits count UTF-16 code units.
  code: S.String.check(
    S.isPattern(/^[^\0]{1,128}$/u),
    S.makeFilter((code) => code.length <= 128),
  ),
  maxAgeMs: nonnegative,
})
export const constraints = S.Struct({
  maxActivePerOwner: S.optionalKey(positive),
  cancellationNoticeMinutes: S.optionalKey(nonnegative),
  rescheduleNoticeMinutes: S.optionalKey(nonnegative),
  requiredCalendars: S.optionalKey(S.Array(calendar)),
})
