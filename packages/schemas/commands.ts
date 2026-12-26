import * as S from 'effect/Schema'
import { seriesIdPattern, timePattern, validIndex } from '../recurrence/src/inputs.ts'
import { validWindow } from '../waitlist/src/inputs.ts'
import { id, instant, integer } from './values.ts'

const revision = integer(1)
const ref = { id, revision }
export const change = S.Struct({ ...ref, key: id })
export const entryChange = S.Struct({ entryId: id, revision, key: id })

const step = S.Struct({
  id,
  serviceId: id,
  resourceIds: S.mutable(S.Array(id)).check(S.isBetweenLength(1, 16), S.isUnique()),
  startTime: instant,
  endTime: S.optionalKey(instant),
  guestCount: S.optionalKey(integer(1)),
  durationMinutes: S.optionalKey(integer(1)),
})
const definition = S.Struct({ id, version: integer(1) })
const steps = S.mutable(S.Array(step)).check(
  S.isBetweenLength(1, 16),
  S.makeFilter((steps) => new Set(steps.map((s) => s.id)).size === steps.length),
  S.makeFilter((steps) => steps.reduce((n, s) => n + s.resourceIds.length, 0) <= 16),
)
const plan = S.Struct({ definition: S.optionalKey(definition), steps })
export { plan as bookingPlan }
export const evaluate = S.Struct({ plan, excludeReservationId: S.optionalKey(id) })
export const create = S.Union([
  S.Struct({ key: id, plan, autoAssign: S.optionalKey(S.Never) }),
  S.Struct({ key: id, plan: S.Struct({ definition, steps }), autoAssign: id }),
])
export const convert = S.Struct({ ...change.fields, plan: S.optionalKey(plan) })
const byPlan = { plan, startTime: S.optionalKey(S.Never) }
const byTime = { startTime: instant, plan: S.optionalKey(S.Never) }
export const previewReschedule = S.Union([
  S.Struct({ ...ref, ...byPlan }),
  S.Struct({ ...ref, ...byTime }),
])
export const reschedule = S.Union([
  S.Struct({ ...change.fields, ...byPlan }),
  S.Struct({ ...change.fields, ...byTime }),
])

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

export const join = S.Union([
  S.Struct({ key: id, plan, window: S.optionalKey(S.Never) }),
  S.Struct({ key: id, window: startWindow, plan: S.optionalKey(S.Never) }),
])
