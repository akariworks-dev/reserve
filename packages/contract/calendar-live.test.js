import { createReserve } from '@akariworks/reserve'
import { memoryStorage } from '@akariworks/reserve-testing'
import { catalog } from './fixtures.ts'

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

for (const provider of ['google', 'microsoft']) {
  test(provider + ' imported occupancy blocks a hold and leaves both adjacent slots free', async () => {
    const google = provider === 'google'
    const utc = value => ({ dateTime: value.slice(0, -1), timeZone: 'UTC' })
    const calls = []
    const { binding, snapshot } = await checkCalendar(provider, env, async (url, init) => {
      calls.push({ url, init })
      const { timeMin, timeMax } = JSON.parse(init.body)
      return Response.json(google
        ? { timeMin, timeMax, calendars: { [id]: { busy: [{ start, end }] } } }
        : { value: [{ scheduleId: id, scheduleItems: [{ start: utc(start), end: utc(end), status: 'busy' }] }] })
    }, () => Date.parse('2026-12-01T00:00Z'))
    assert.equal(calls.length, 1)
    const [{ url, init }] = calls
    assert.equal(url, google ? 'https://www.googleapis.com/calendar/v3/freeBusy'
      : 'https://graph.microsoft.com/v1.0/me/calendar/getSchedule')
    assert.equal(init.redirect, 'error')
    assert.equal(init.headers.Authorization, 'Bearer ' + (google ? 'google-test' : 'graph-test'))
    const seed = catalog(1)
    seed.resources[0].id = binding.resource
    seed.services[0].duration = 5
    const store = memoryStorage(seed)
    const reserve = createReserve({
      storage: () => store, constraints: { requiredCalendars: [{ code: binding.code, maxAgeMs: binding.maxAgeMs }] }, clock: () => snapshot.asOf,
    })
    const api = reserve.forRequest({ scope: binding.scope, principal: 'test', timezone: 'UTC', providers: [snapshot] })
    const step = startTime => ({ serviceId: 'visit', resourceIds: [binding.resource], startTime })
    for (const free of ['2026-12-15T09:55:00.000Z', end])
      assert.deepEqual(await api.availability.check(step(free)), {
        available: true, startTime: free, endTime: new Date(Date.parse(free) + 300000).toISOString(),
      })
    const hold = startTime => api.holds.create({
      key: 'hold-' + Date.parse(startTime), plan: { steps: [{ id: 'check', ...step(startTime) }] },
    })
    await assert.rejects(hold(start), { code: 'slot_taken' })
    assert.ok((await hold(end)).id)
    assert.equal(calls.length, 1)
  })
}

test('invalid live input never contacts the provider and errors omit sensitive details', async () => {
  let count = 0
  const fail = async () => {
    count++
    throw Error('private-calendar ' + env.GOOGLE_ACCESS_TOKEN)
  }
  for (const changes of [{ GOOGLE_ACCESS_TOKEN: ' ' }, { GOOGLE_CALENDAR_ID: '' },
    { BUSY_START: '2026-12-15' }, { BUSY_END: start }, { BUSY_END: '2026-12-17T10:00:00.000Z' }])
    await assert.rejects(checkCalendar('google', { ...env, ...changes }, fail))
  assert.equal(count, 0)
  await assert.rejects(checkCalendar('google', env, fail), error =>
    /Refresh failed/.test(error.message) && !/private-calendar|google-test/.test(error.message))
})
