import * as S from 'effect/Schema'
import { canonicalInstant, instantPattern } from '../contracts/time.ts'

export const integer = (minimum: number, maximum = Number.MAX_SAFE_INTEGER) =>
  S.Int.check(S.isBetween({ minimum, maximum }))

// The Unicode pattern also exports to JSON Schema. JS limits count UTF-16 code units.
export const id = S.String.check(
  S.isPattern(/^[^\0]{1,128}$/u),
  S.makeFilter((value) => value.length <= 128),
)

export const resourceIds = (max: number) =>
  S.mutable(S.Array(id)).check(S.isBetweenLength(1, max), S.isUnique())

export const instant = S.String.check(
  S.isPattern(instantPattern),
  S.makeFilter((value) => canonicalInstant(value) !== null),
)
