import { bearer, discard, readJSON, valid, retry } from './http.js'
import { google, googleCalendar, freeBusy } from './responses.js'
import type { Binding, CalendarSource } from './index.js'

function timestamp(value: unknown, roundUp = false) {
  valid(typeof value === 'string' &&
    /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value))
  const day = Date.parse(value.slice(0, 10))
  valid(Number.isFinite(day) && new Date(day).toISOString().slice(0, 10) === value.slice(0, 10))
  const result = Date.parse(value)
  valid(Number.isFinite(result))
  const tail = value.split('.')[1]?.split(/[Z+-]/)[0].slice(3)
  return result + (roundUp && /[1-9]/.test(tail ?? '') ? 1 : 0)
}

export function googleFreeBusy(options: {
  binding: Pick<Binding, 'scope' | 'bindingId'>
  calendarId: string
  accessToken: () => Promise<string>
  request?: typeof fetch
  timeoutMs?: number
}): CalendarSource {
  const { calendarId, accessToken, request = fetch, timeoutMs = 10000 } = options
  const { scope, bindingId } = options.binding
  valid(typeof calendarId === 'string' && calendarId.trim())
  valid(Number.isSafeInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 2147483647)
  return async ({ binding, coverage, cursor }) => {
    valid(binding.scope === scope && binding.bindingId === bindingId && cursor === undefined)
    const signal = AbortSignal.timeout(timeoutMs)
    const token = await bearer(accessToken, signal)
    const response = await request('https://www.googleapis.com/calendar/v3/freeBusy', {
      method: 'POST', redirect: 'error', signal,
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        timeMin: new Date(coverage.from).toISOString(), timeMax: new Date(coverage.to).toISOString(),
        timeZone: 'UTC', items: [{ id: calendarId }],
      }),
    })
    if (response.status !== 200 && response.status !== 403) await discard(response)
    if (response.status === 403) {
      const error = await response.json().catch(() => null)
      const reason = error?.error?.errors?.[0]?.reason
      if (reason !== 'rateLimitExceeded' && reason !== 'userRateLimitExceeded') return { revoked: true }
    }
    if (response.status === 403 || response.status === 429 || response.status >= 500) {
      return retry(response)
    }
    if (response.status === 401 || response.status === 404) return { revoked: true }
    valid(response.status === 200)
    const data: unknown = await readJSON(response)
    valid(google(data) && !data.error && Object.hasOwn(data.calendars, calendarId))
    valid(timestamp(data.timeMin, true) <= coverage.from && timestamp(data.timeMax) >= coverage.to)
    const calendar = data.calendars[calendarId]
    valid(googleCalendar(calendar))
    const { errors = [] } = calendar
    if (errors.some(e => e && typeof e === 'object' && 'reason' in e && e.reason === 'notFound'))
      return { revoked: true }
    valid(errors.length === 0 && freeBusy(calendar.busy))
    const busy = calendar.busy.map(item => ({
      start: timestamp(item.start), end: timestamp(item.end, true),
    }))
    return { scope, bindingId, version: crypto.randomUUID(), coverage, complete: true, busy }
  }
}
