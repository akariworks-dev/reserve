import { bearer, discard, readJSON, valid, retry } from './http.js'
import type { Binding, CalendarSource } from './index.js'

// Graph returns dateTimeTimeZone with up to seven fractional digits.
// Round outwards so a partial millisecond never opens a false gap.
function utc(value: { dateTime?: unknown; timeZone?: unknown }, end: boolean) {
  valid(value?.timeZone === 'UTC' && typeof value.dateTime === 'string')
  const match = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,7}))?Z?$/.exec(value.dateTime)
  valid(match)
  const fraction = match[2] ?? ''
  const iso = match[1] + '.' + fraction.padEnd(3, '0').slice(0, 3) + 'Z'
  const ms = Date.parse(iso)
  valid(Number.isFinite(ms) && new Date(ms).toISOString() === iso)
  return ms + (end && /[1-9]/.test(fraction.slice(3)) ? 1 : 0)
}

export function microsoftSchedule(options: {
  binding: Pick<Binding, 'scope' | 'bindingId'>
  mailbox: string
  accessToken: () => Promise<string>
  request?: typeof fetch
  timeoutMs?: number
}): CalendarSource {
  const { scope, bindingId } = options.binding
  const { mailbox, accessToken, request = fetch, timeoutMs = 10000 } = options
  valid(typeof mailbox === 'string' && /^[^\s@]+@[^\s@]+$/.test(mailbox))
  valid(Number.isSafeInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 2147483647)
  const instant = (ms: number) => ({ dateTime: new Date(ms).toISOString().slice(0, -1), timeZone: 'UTC' })
  return async ({ binding, coverage, cursor }) => {
    valid(binding.scope === scope && binding.bindingId === bindingId && cursor === undefined)
    valid(coverage.from < coverage.to && coverage.to - coverage.from < 62 * 86400000)
    const signal = AbortSignal.timeout(timeoutMs)
    const token = await bearer(accessToken, signal)
    const response = await request('https://graph.microsoft.com/v1.0/me/calendar/getSchedule', {
      method: 'POST', redirect: 'error', signal,
      headers: {
        Authorization: 'Bearer ' + token, 'Content-Type': 'application/json',
        Prefer: 'outlook.timezone="UTC"',
      },
      body: JSON.stringify({
        schedules: [mailbox], startTime: instant(coverage.from), endTime: instant(coverage.to),
      }),
    })
    if (response.status !== 200) await discard(response)
    if (response.status === 429 || response.status >= 500) return retry(response)
    if ([401, 403, 404].includes(response.status)) return { revoked: true }
    valid(response.status === 200)
    const body = await readJSON(response)
    valid(body && !body.error && !body['@odata.nextLink'] && Array.isArray(body.value) && body.value.length === 1)
    const schedule = body.value[0]
    valid(typeof schedule?.scheduleId === 'string' && schedule.scheduleId.toLowerCase() === mailbox.toLowerCase())
    valid(!schedule.error && Array.isArray(schedule.scheduleItems))
    const busy = []
    for (const item of schedule.scheduleItems) {
      if (item?.status === 'free') continue
      valid(['busy', 'tentative', 'oof', 'workingElsewhere'].includes(item?.status))
      const start = utc(item.start, false)
      const end = utc(item.end, true)
      valid(start < end)
      busy.push({ start, end })
    }
    return { scope, bindingId, version: crypto.randomUUID(), coverage, complete: true, busy }
  }
}
