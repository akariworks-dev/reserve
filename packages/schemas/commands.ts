import * as S from 'effect/Schema'
import { id, integer } from './values.ts'

const revision = integer(1)
export const change = S.Struct({ id, revision, key: id })
export const entryChange = S.Struct({ entryId: id, revision, key: id })

const seriesId = S.String.check(S.isPattern(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u))
const range = { seriesId, fromIndex: S.optionalKey(integer(0, 99)) }
export const seriesRef = S.Struct({ seriesId })
export const seriesRange = S.Struct(range)
export const previewMove = S.Struct({
  ...range,
  shift: S.Struct({
    time: S.String.check(S.isPattern(/^(?:[01]\d|2[0-3]):[0-5]\d$/u)),
    days: S.optionalKey(integer(-365, 365)),
    fold: S.optionalKey(S.Literals(['earlier', 'later'])),
  }),
})
