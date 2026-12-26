import * as S from 'effect/Schema'
import { canonicalInstant, instantPattern } from '../contracts/time.ts'
import { seriesIdPattern, timePattern, validIndex } from '../recurrence/src/inputs.ts'
import { validWindow } from '../waitlist/src/inputs.ts'
import { id, integer } from './values.ts'

const revision = integer(1)
export const change = S.Struct({ id, revision, key: id })
export const entryChange = S.Struct({ entryId: id, revision, key: id })

const seriesId = S.String.check(S.isPattern(seriesIdPattern))
const index = integer(0, 99)
const range = { seriesId, fromIndex: S.optionalKey(index) }
const shift = S.Struct({
  time: S.String.check(S.isPattern(timePattern)),
  days: S.optionalKey(integer(-365, 365)),
  fold: S.optionalKey(S.Literals(['earlier', 'later'])),
})
export const seriesRef = S.Struct({ seriesId })
export const seriesRange = S.Struct(range)
export const previewMove = S.Struct({ ...range, shift })

const instant = S.String.check(
  S.isPattern(instantPattern),
  S.makeFilter((value) => canonicalInstant(value) !== null),
)
const occurrence = { seriesId, index, key: id, revision, bookingRevision: revision }
export const occurrenceChange = S.Union([
  S.Struct({ ...occurrence, action: S.Literal('cancel'), startTime: S.optionalKey(S.Never) }),
  S.Struct({ ...occurrence, action: S.Literal('reschedule'), startTime: instant }),
])

const target = { index, revision }
const batch = { ...range, revision, key: id }
const inRange = S.makeFilter(
  ({ fromIndex = 0, targets }: { fromIndex?: number; targets: readonly { index: number }[] }) =>
    targets.every((row) => validIndex(row.index, fromIndex)),
)
export const cancelSeries = S.Struct({
  ...batch,
  targets: S.mutable(S.Array(S.Struct(target))).check(S.isMaxLength(100)),
}).check(inRange)
export const rescheduleSeries = S.Struct({
  ...batch,
  shift,
  targets: S.mutable(S.Array(S.Struct({ ...target, startTime: instant }))).check(
    S.isMaxLength(100),
  ),
}).check(inRange)

export const startWindow = S.Struct({
  from: instant,
  to: instant,
  serviceId: id,
  resourceIds: S.mutable(S.Array(id)).check(S.isBetweenLength(1, 100), S.isUnique()),
  guestCount: S.optionalKey(integer(1)),
  durationMinutes: S.optionalKey(integer(1)),
}).check(S.makeFilter(({ from, to }) => validWindow(from, to)))
