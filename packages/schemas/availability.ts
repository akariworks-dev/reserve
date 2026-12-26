import * as S from 'effect/Schema'
import { ReservationError } from '@akariworks/reserve-contracts'
import {
  maxConstraintMinutes,
  requirements,
  selections,
  validateRange,
} from '../engine/dist/requirements.js'
import { DAY_KEY_RE } from '../engine/dist/utilities/timezoneUtils.js'
import { id, instant, integer, resourceIds } from './values.ts'

// Keep calendar, dependency and aggregate limits in the engine's input parsers.
function accepts<T>(parse: (input: T) => unknown) {
  return S.makeFilter<T>((input) => {
    try {
      parse(input)
      return true
    } catch (error) {
      if (error instanceof ReservationError) return error.code
      throw error
    }
  })
}

const day = S.String.check(S.isPattern(DAY_KEY_RE))
const query = {
  range: S.Struct({ from: day, to: day }).check(accepts(validateRange)),
  notBefore: S.optionalKey(instant),
  excludeReservationId: S.optionalKey(id),
}

const absent = S.optionalKey(S.Never)
const team = resourceIds(16)
const resources = S.Union([
  S.Struct({
    anyOf: resourceIds(100),
    allOf: absent,
  }),
  S.Struct({ allOf: team, anyOf: absent }),
])
const alternatives = S.mutable(S.Array(S.Struct({ id, resources: team }))).check(
  S.isBetweenLength(1, 100),
)
const service = {
  serviceId: id,
  guestCount: S.optionalKey(integer(1)),
  durationMinutes: S.optionalKey(integer(1, 1440)),
}
export const check = S.Struct({
  ...service,
  resourceIds: team,
  startTime: instant,
  endTime: S.optionalKey(instant),
  excludeReservationId: query.excludeReservationId,
})

const request = {
  ...query,
  ...service,
  projection: S.optionalKey(S.Literals(['slots', 'first', 'summary', 'days', 'resources'])),
}
export const search = S.Union([
  S.Struct({ ...request, resources, alternatives: absent }),
  S.Struct({ ...request, alternatives, resources: absent }),
]).check(accepts(selections))

const gap = S.optionalKey(integer(0, maxConstraintMinutes))
const step = { id, ...service, resources }
const requirement = S.Union([
  S.Struct({
    ...step,
    after: S.optionalKey(id),
    minGapMinutes: gap,
    maxGapMinutes: gap,
    parallelWith: absent,
  }),
  S.Struct({
    ...step,
    parallelWith: id,
    after: absent,
    minGapMinutes: absent,
    maxGapMinutes: absent,
  }),
])
const steps = S.mutable(S.Array(requirement)).check(S.isBetweenLength(1, 16), accepts(requirements))

export const findPlans = S.Struct({
  ...query,
  steps: S.optionalKey(steps),
  projection: S.optionalKey(S.Literals(['plans', 'starts'])),
  limit: S.optionalKey(integer(1, 100)),
  constraints: S.optionalKey(
    S.Struct({ maxTotalDurationMinutes: S.optionalKey(integer(1, maxConstraintMinutes)) }),
  ),
})
