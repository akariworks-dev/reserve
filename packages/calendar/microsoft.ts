import { calendarPost, failedRead, readJSON, valid } from './http.js'
import { graph } from './responses.js'
import type { Binding, CalendarSource } from './index.js'

// Graph returns dateTimeTimeZone with up to seven fractional digits.
// Round outwards so a partial millisecond never opens a false gap.
function utc(dateTime: string, end: boolean) {
  const match = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,7}))?Z?$/.exec(dateTime)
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
  const { mailbox } = options
  valid(typeof mailbox === 'string' && /^[^\s@]+@[^\s@]+$/.test(mailbox))
  const post = calendarPost(options)
  const instant = (ms: number) => ({ dateTime: new Date(ms).toISOString().slice(0, -1), timeZone: 'UTC' })
  return async ({ binding, coverage, cursor }) => {
    valid(binding.scope === scope && binding.bindingId === bindingId && cursor === undefined)
    valid(coverage.from < coverage.to && coverage.to - coverage.from < 62 * 86400000)
    const response = await post('https://graph.microsoft.com/v1.0/me/calendar/getSchedule', {
      schedules: [mailbox], startTime: instant(coverage.from), endTime: instant(coverage.to),
    }, { Prefer: 'outlook.timezone="UTC"' })
    if (response.status !== 200) return failedRead(response)
    const body: unknown = await readJSON(response)
    valid(graph(body) && !body.error && !body['@odata.nextLink'])
    const schedule = body.value[0]
    valid(!schedule.error && schedule.scheduleId.toLowerCase() === mailbox.toLowerCase())
    const busy = []
    for (const item of schedule.scheduleItems) {
      if (item.status === 'free') continue
      const start = utc(item.start.dateTime, false)
      const end = utc(item.end.dateTime, true)
      valid(start < end)
      busy.push({ start, end })
    }
    return { scope, bindingId, version: crypto.randomUUID(), coverage, complete: true, busy }
  }
}
