import * as S from 'effect/Schema'

export const integer = (minimum: number, maximum = Number.MAX_SAFE_INTEGER) =>
  S.Int.check(S.isBetween({ minimum, maximum }))

// The Unicode pattern also exports to JSON Schema. JS limits count UTF-16 code units.
export const id = S.String.check(
  S.isPattern(/^[^\0]{1,128}$/u),
  S.makeFilter((value) => value.length <= 128),
)
