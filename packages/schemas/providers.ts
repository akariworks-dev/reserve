import * as S from 'effect/Schema'

// Providers can add metadata. The adapters check error and paging signals on the original JSON.
const time = S.Struct({ dateTime: S.String, timeZone: S.Literal('UTC') })
const event = S.Union([
  S.Struct({
    status: S.Literals(['busy', 'tentative', 'oof', 'workingElsewhere']),
    start: time,
    end: time,
  }),
  S.Struct({ status: S.Literal('free') }),
])
export const graph = S.Struct({
  value: S.Array(
    S.Struct({
      scheduleId: S.String,
      scheduleItems: S.Array(event),
      error: S.optionalKey(S.Unknown),
    }),
  ).check(S.isBetweenLength(1, 1)),
  error: S.optionalKey(S.Unknown),
  '@odata.nextLink': S.optionalKey(S.Unknown),
})

export const google = S.Struct({
  timeMin: S.String,
  timeMax: S.String,
  calendars: S.Record(S.String, S.Unknown),
  error: S.optionalKey(S.Unknown),
})
// Only inspect the requested calendar. A revoked calendar may have no busy array.
export const googleCalendar = S.Struct({
  errors: S.optionalKey(S.Array(S.Unknown)),
  busy: S.optionalKey(S.Unknown),
})
export const freeBusy = S.Array(S.Struct({ start: S.String, end: S.String }))
