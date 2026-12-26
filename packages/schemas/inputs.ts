import * as S from 'effect/Schema'
import { ReservationError } from '@akariworks/reserve-contracts'
import { SeriesRuleError } from '../recurrence/recurrence-preview.js'
import { DAY_KEY_RE } from '../engine/dist/utilities/timezoneUtils.js'

// Keep calendar, dependency and aggregate limits in the native input parsers.
export function accepts<T>(parse: (input: T) => unknown) {
  return S.makeFilter<T>((input) => {
    try {
      parse(input)
      return true
    } catch (error) {
      if (error instanceof ReservationError) return error.code
      if (error instanceof SeriesRuleError) return error.message
      throw error
    }
  })
}

export const absent = S.optionalKey(S.Never)
export const day = S.String.check(S.isPattern(DAY_KEY_RE))
