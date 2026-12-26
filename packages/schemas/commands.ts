import * as S from 'effect/Schema'
import { normalizePlan } from '@akariworks/reserve-contracts'
import { seriesIdPattern, timePattern, validIndex } from '../recurrence/src/inputs.ts'
import { previewSeries as expandRule } from '../recurrence/recurrence-preview.js'
import { maxAdditionalRanges, validWindow, windowResources } from '../waitlist/src/inputs.ts'
import { absent, accepts, day } from './inputs.ts'
import { id, instant, integer, resourceIds } from './values.ts'

export { check, findPlans, search } from './availability.ts'

const revision = integer(1)
export const bookingRef = S.Struct({ id })
export const entryRef = S.Struct({ entryId: id })
const ref = { ...bookingRef.fields, revision }
export const change = S.Struct({ ...ref, key: id })
export const entryChange = S.Struct({ ...entryRef.fields, revision, key: id })

const step = S.Struct({
  id,
  serviceId: id,
  resourceIds: resourceIds(16),
  startTime: instant,
  endTime: S.optionalKey(instant),
  guestCount: S.optionalKey(integer(1)),
  durationMinutes: S.optionalKey(integer(1)),
})
const definition = S.Struct({ id, version: integer(1) })
const steps = S.mutable(S.Array(step)).check(S.isBetweenLength(1, 16))
const validPlan = accepts(normalizePlan)
const plan = S.Struct({ definition: S.optionalKey(definition), steps }).check(validPlan)
export { plan as bookingPlan }
export const evaluate = S.Struct({ plan, excludeReservationId: S.optionalKey(id) })
const manual = { plan, autoAssign: absent }
const assigned = { plan: S.Struct({ definition, steps }).check(validPlan), autoAssign: id }
export const create = S.Union([
  S.Struct({ key: id, ...manual }),
  S.Struct({ key: id, ...assigned }),
])
export const convert = S.Struct({ ...change.fields, plan: S.optionalKey(plan) })
const byPlan = { plan, startTime: absent }
const byTime = { startTime: instant, plan: absent }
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
const time = S.String.check(S.isPattern(timePattern))
const fold = S.optionalKey(S.Literals(['earlier', 'later']))
const shift = S.Struct({ time, days: S.optionalKey(integer(-365, 365)), fold })
const schedule = {
  first: day,
  time,
  timeZone: S.String.check(S.isPattern(/^[^+-]/u)),
  fold,
  exclude: S.optionalKey(S.mutable(S.Array(day)).check(S.isMaxLength(99), S.isUnique())),
}
// A series spans at most 365 days (52 whole weeks), including skipped dates.
const rule = S.Union([
  S.Struct({
    ...schedule,
    frequency: S.Literal('daily'),
    count: integer(1, 100),
    interval: S.optionalKey(integer(1, 365)),
  }),
  S.Struct({
    ...schedule,
    frequency: S.Literal('weekly'),
    count: integer(1, 53),
    interval: S.optionalKey(integer(1, 52)),
  }),
])
  .check(accepts(expandRule))
  .annotate({ identifier: 'SeriesRule' })
const manualSeries = { rule, ...manual, sameAssignee: absent }
const assignedSeries = { rule, ...assigned, sameAssignee: S.optionalKey(S.Boolean) }
export const previewSeries = S.Union([S.Struct(manualSeries), S.Struct(assignedSeries)])
export const createSeries = S.Union([
  S.Struct({ key: id, ...manualSeries }),
  S.Struct({ key: id, ...assignedSeries }),
])
export const seriesRef = S.Struct({ seriesId })
export const seriesRange = S.Struct(range)
export const previewMove = S.Struct({ ...range, shift })

const occurrence = { seriesId, index, key: id, revision, bookingRevision: revision }
export const occurrenceChange = S.Union([
  S.Struct({ ...occurrence, action: S.Literal('cancel'), startTime: absent }),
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

const startRange = S.Struct({ from: instant, to: instant })
const windowFields = {
  ...startRange.fields,
  additionalRanges: S.optionalKey(S.mutable(S.Array(startRange)).check(S.isBetweenLength(1, maxAdditionalRanges))),
  serviceId: id,
  guestCount: S.optionalKey(integer(1)),
  durationMinutes: S.optionalKey(integer(1)),
}
const resourceSets = S.mutable(S.Array(resourceIds(16))).check(S.isBetweenLength(1, 100), S.isUnique())
export const startWindow = S.Union([
  S.Struct({ ...windowFields, resourceIds: resourceIds(100), resourceSets: absent }),
  S.Struct({ ...windowFields, resourceSets, resourceIds: absent }),
]).check(
  S.makeFilter(({ from, to, additionalRanges }) => validWindow(from, to, additionalRanges)),
  accepts(windowResources),
)

export const join = S.Union([
  S.Struct({ key: id, plan, window: absent }),
  S.Struct({ key: id, window: startWindow, plan: absent }),
])
