import * as S from 'effect/Schema'
import { id, integer } from './values.ts'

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
  code: id,
  maxAgeMs: nonnegative,
})
export const constraints = S.Struct({
  maxActivePerOwner: S.optionalKey(positive),
  cancellationNoticeMinutes: S.optionalKey(nonnegative),
  rescheduleNoticeMinutes: S.optionalKey(nonnegative),
  requiredCalendars: S.optionalKey(S.Array(calendar)),
})
