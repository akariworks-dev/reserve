import assert from 'node:assert/strict'
import test from 'node:test'
import { checkCalendar } from './calendar-live.js'

const start = '2026-12-15T10:00:00.000Z'
const end = '2026-12-15T10:30:00.000Z'
const id = 'room@example.test'
const env = {
  BUSY_START: start, BUSY_END: end,
  GOOGLE_CALENDAR_ID: id, GOOGLE_ACCESS_TOKEN: 'google-test',
  MICROSOFT_MAILBOX: id, MICROSOFT_ACCESS_TOKEN: 'graph-test',
}

test('live check requires an exact Google interval and free margins', async () => {
  const reply = busy => async (_, init) => {
    const { timeMin, timeMax } = JSON.parse(init.body)
    assert.equal(timeMin, '2026-12-15T09:55:00.000Z')
    assert.equal(timeMax, '2026-12-15T10:35:00.000Z')
    return Response.json({ timeMin, timeMax, calendars: { [id]: { busy } } })
  }
  await checkCalendar('google', env, reply([{ start, end }]))
  for (const busy of [[], [{ start, end: '2026-12-15T10:31:00.000Z' }]])
    await assert.rejects(checkCalendar('google', env, reply(busy)), /exact busy interval/)
})

test('live check verifies Graph UTC times and rejects revoked access', async () => {
  const utc = value => ({ dateTime: value.slice(0, -1), timeZone: 'UTC' })
  const scheduleItems = [{ start: utc(start), end: utc(end), status: 'busy' }]
  await checkCalendar('microsoft', env, async () =>
    Response.json({ value: [{ scheduleId: id, scheduleItems }] }))
  await assert.rejects(checkCalendar('microsoft', env, async () =>
    new Response(null, { status: 401 })), /Refresh failed/)
})
