import { requireThat } from '@akariworks/reserve-contracts'
import type { Binding, CalendarSource } from './index.js'

function valid(value: unknown): asserts value {
  requireThat(!!value, 'calendar_unavailable', 503)
}

function timestamp(value: unknown) {
  valid(typeof value === 'string' &&
    /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value))
  const day = Date.parse(value.slice(0, 10))
  valid(Number.isFinite(day) && new Date(day).toISOString().slice(0, 10) === value.slice(0, 10))
  const result = Date.parse(value)
  valid(Number.isFinite(result))
  return result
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
    const token = await accessToken()
    valid(typeof token === 'string' && token.trim() && !/\s/.test(token))
    const response = await request('https://www.googleapis.com/calendar/v3/freeBusy', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        timeMin: new Date(coverage.from).toISOString(), timeMax: new Date(coverage.to).toISOString(),
        timeZone: 'UTC', items: [{ id: calendarId }],
      }),
    })
    if (response.status === 403) {
      const error = await response.json().catch(() => null)
      const reason = error?.error?.errors?.[0]?.reason
      if (reason !== 'rateLimitExceeded' && reason !== 'userRateLimitExceeded') return { revoked: true }
    }
    if (response.status === 403 || response.status === 429 || response.status >= 500) {
      const header = response.headers.get('retry-after')
      const delay = header === null ? 1000 : /^\d+$/.test(header)
        ? Number(header) * 1000 : Math.max(0, Date.parse(header) - Date.now())
      return { retryAfterMs: Number.isFinite(delay) ? delay : 1000 }
    }
    if (response.status === 401 || response.status === 404) return { revoked: true }
    valid(response.ok)
    const data = await response.json()
    valid(data?.calendars && Object.hasOwn(data.calendars, calendarId))
    valid(timestamp(data.timeMin) <= coverage.from && timestamp(data.timeMax) >= coverage.to)
    const calendar = data.calendars[calendarId]
    if (calendar?.errors?.some?.((e: { reason?: string }) => e?.reason === 'notFound'))
      return { revoked: true }
    valid(calendar && (!calendar.errors || (Array.isArray(calendar.errors) && !calendar.errors.length)))
    valid(Array.isArray(calendar.busy))
    const busy = calendar.busy.map((item: { start: string; end: string }) => ({
      start: timestamp(item?.start), end: timestamp(item?.end),
    }))
    return { scope, bindingId, version: crypto.randomUUID(), coverage, complete: true, busy }
  }
}
