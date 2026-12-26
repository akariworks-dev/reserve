import { brokenBody } from './calendar-cleanup.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { googleFreeBusy } from '@akariworks/reserve-calendar/google'
import { createCalendarStore } from '@akariworks/reserve-calendar'

const binding = { scope: 'clinic', code: 'staff', bindingId: 'doctor-v1', resource: 'staff0', maxAgeMs: 60000 }
const calendarId = 'doctor@example.test'
const timeMin = '2026-10-25T00:00:00.000Z'
const timeMax = '2026-10-26T00:00:00.000Z'
const coverage = { from: Date.parse(timeMin), to: Date.parse(timeMax) }
const busy = [{ start: '2026-10-25T02:30:00+02:00', end: '2026-10-25T02:30:00+01:00' }]
const data = { timeMin, timeMax, calendars: { [calendarId]: { busy } } }
const source = request => googleFreeBusy({ binding, calendarId, request, accessToken: async () => 'secret' })

test('Google FreeBusy retries a quota response and stores only normalized busy time', async () => {
  const store = createCalendarStore()
  store.bind(binding)
  let calls = 0
  const adapter = source(async (url, init) => {
    assert.equal(url, 'https://www.googleapis.com/calendar/v3/freeBusy')
    assert.equal(init.redirect, 'error')
    assert.equal(init.method, 'POST')
    assert.equal(init.headers.Authorization, 'Bearer secret')
    assert.deepEqual(JSON.parse(init.body), { timeMin, timeMax, timeZone: 'UTC', items: [{ id: calendarId }] })
    if (!calls++) return brokenBody(429)
    return Response.json(data)
  })
  assert.ok(await store.refresh(binding, coverage, adapter))
  const result = store.read(binding)
  assert.equal(calls, 2)
  assert.deepEqual(result.intervals, [{
    resource: 'staff0', blockedStart: coverage.from + 1800000, blockedEnd: coverage.from + 5400000,
  }])
  assert.doesNotMatch(JSON.stringify(result), /secret|doctor@example/)
  await assert.rejects(adapter({ binding: { ...binding, scope: 'other' }, coverage }), { code: 'calendar_unavailable' })
  assert.equal(calls, 2)
})

test('Google distinguishes a quota 403 from a revoked calendar', async () => {
  const denied = reason => source(async () => Response.json({ error: { errors: [{ reason }] } },
    { status: 403, headers: { 'Retry-After': '2' } }))({ binding, coverage })
  for (const reason of ['rateLimitExceeded', 'userRateLimitExceeded'])
    assert.deepEqual(await denied(reason), { retryAfterMs: 2000 })
  assert.deepEqual(await denied('forbidden'), { revoked: true })
})

test('incomplete Google responses never erase busy intervals and lost access invalidates them', async () => {
  const store = createCalendarStore()
  store.bind(binding)
  const refresh = payload => store.refresh(binding, coverage, source(async () => Response.json(payload)))
  await refresh(data)
  for (const payload of [
    { ...data, timeMin: timeMax }, { ...data, calendars: {} },
    { ...data, calendars: { [calendarId]: { busy: [null] } } },
    { ...data, calendars: { [calendarId]: { busy: [], errors: { some: true } } } },
    { ...data, calendars: { [calendarId]: { busy: [], errors: [{ reason: 'internalError' }] } } },
    { ...data, calendars: { [calendarId]: { busy: [{ start: '2026-02-31T12:00:00Z', end: timeMax }] } } },
  ]) {
    await assert.rejects(refresh(payload), { code: 'calendar_unavailable', status: 503 })
    assert.equal(store.read(binding).intervals.length, 1)
  }
  assert.equal(await refresh({ ...data, calendars: { [calendarId]: { errors: [{ reason: 'notFound' }] } } }), false)
  assert.equal(store.read(binding), undefined)
})

test('Google partial success and top-level errors cannot establish free time', async () => {
  const empty = { ...data, calendars: { [calendarId]: { busy: [] } } }
  for (const response of [Response.json(empty, { status: 206 }), Response.json({ ...empty, error: {} })]) {
    await assert.rejects(source(async () => response)({ binding, coverage }), { code: 'calendar_unavailable' })
  }
})

test('Google fractional seconds never shorten a busy interval or enlarge coverage', async () => {
  const item = { start: '2026-10-25T00:00:00.001001Z', end: '2026-10-25T00:00:00.002001Z' }
  const page = await source(async () => Response.json({
    ...data, calendars: { [calendarId]: { busy: [item] } },
  }))({ binding, coverage })
  assert.deepEqual(page.busy, [{ start: coverage.from + 1, end: coverage.from + 3 }])
  await assert.rejects(source(async () => Response.json({ ...data, timeMin: '2026-10-25T00:00:00.000001Z' }))(
    { binding, coverage }), { code: 'calendar_unavailable' })
})
