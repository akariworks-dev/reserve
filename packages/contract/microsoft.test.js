import { brokenBody } from './calendar-cleanup.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createCalendarStore } from '@akariworks/reserve-calendar'
import { microsoftSchedule } from '@akariworks/reserve-calendar/microsoft'

const mailbox = 'staff@example.test'
const binding = { scope: 'host', bindingId: 'account-1', code: 'graph', resource: 'staff0', maxAgeMs: 60000 }
const from = Date.parse('2026-10-25T00:00:00Z')
const coverage = { from, to: from + 86400000 }
const start = { dateTime: '2026-10-25T00:30:00.0010001', timeZone: 'UTC' }
const end = { dateTime: '2026-10-25T01:30:00.0010001', timeZone: 'UTC' }
const item = { start, end, status: 'busy', subject: 'private' }
const schedule = { scheduleId: mailbox.toUpperCase(), scheduleItems: [item] }
const adapter = request => microsoftSchedule({ binding, mailbox, accessToken: async () => 'secret', request })
const reply = data => adapter(async () => Response.json(data))
const unavailable = { code: 'calendar_unavailable' }

test('Graph sends one UTC schedule query, retries throttling and discards private fields', async () => {
  const store = createCalendarStore()
  store.bind(binding)
  let calls = 0
  const source = adapter(async (url, init) => {
    assert.equal(url, 'https://graph.microsoft.com/v1.0/me/calendar/getSchedule')
    assert.equal(init.redirect, 'error')
    assert.equal(init.method, 'POST')
    assert.equal(init.headers.Authorization, 'Bearer secret')
    assert.equal(init.headers.Prefer, 'outlook.timezone="UTC"')
    assert.deepEqual(JSON.parse(init.body), {
      schedules: [mailbox],
      startTime: { dateTime: '2026-10-25T00:00:00.000', timeZone: 'UTC' },
      endTime: { dateTime: '2026-10-26T00:00:00.000', timeZone: 'UTC' },
    })
    if (!calls++) return new Response(null, { status: 429, headers: { 'Retry-After': '0' } })
    return Response.json({ value: [schedule] })
  })
  assert.ok(await store.refresh(binding, coverage, source))
  assert.equal(calls, 2)
  const snapshot = store.read(binding)
  assert.deepEqual(snapshot.intervals, [{
    resource: 'staff0', blockedStart: from + 1800001, blockedEnd: from + 5400002,
  }])
  assert.doesNotMatch(JSON.stringify(snapshot), /secret|private|example.test/i)
})

test('Graph treats only explicit free events as available', async () => {
  const free = reply({ value: [{ ...schedule, scheduleItems: [{ status: 'free' }] }] })
  assert.deepEqual((await free({ binding, coverage })).busy, [])
  for (const status of ['free', 'busy', 'tentative', 'oof', 'workingElsewhere']) {
    const source = reply({ value: [{ ...schedule, scheduleItems: [{ ...item, status }] }] })
    assert.equal((await source({ binding, coverage })).busy.length, status === 'free' ? 0 : 1)
  }
})

test('partial schedules, malformed times and errors preserve the previous snapshot', async () => {
  const store = createCalendarStore()
  store.bind(binding)
  const refresh = data => store.refresh(binding, coverage, reply(data))
  await refresh({ value: [schedule] })
  for (const bad of [
    { value: [schedule], error: {} }, { value: [{ ...schedule, scheduleItems: [{ status: 'busy' }] }] },
    { value: [] }, { value: [schedule, schedule] }, { value: [schedule], '@odata.nextLink': 'partial' },
    { value: [{ ...schedule, error: { responseCode: 'ErrorCalendarViewRangeTooBig' } }] },
    { value: [{ ...schedule, scheduleId: 'other' }] }, { value: [{ scheduleId: mailbox }] },
    ...[{ status: 'unknown' }, { start: end, end: start }, { end: { ...end, timeZone: 'local' } },
      { start: { ...start, dateTime: '2026-02-31T12:00:00' } }].map(change =>
      ({ value: [{ ...schedule, scheduleItems: [{ ...item, ...change }] }] })),
  ]) {
    await assert.rejects(refresh(bad), unavailable)
    assert.equal(store.read(binding).intervals.length, 1)
  }
  assert.ok(await refresh({ value: [{ ...schedule, scheduleItems: [] }] }))
  assert.deepEqual(store.read(binding).intervals, [])
})

test('Graph rejects a different account and oversized windows before acquiring a token', async () => {
  const source = microsoftSchedule({ binding, mailbox, accessToken: async () => assert.fail() })
  for (const input of [
    { binding: { ...binding, scope: 'other' }, coverage },
    { binding: { ...binding, bindingId: 'other' }, coverage },
    { binding, coverage: { from, to: from + 62 * 86400000 } },
  ]) await assert.rejects(source(input), unavailable)
})

test('Graph authorization failure removes previously cached time', async () => {
  const store = createCalendarStore()
  store.bind(binding)
  await store.refresh(binding, coverage, reply({ value: [schedule] }))
  const denied = adapter(async () => brokenBody(403))
  assert.equal(await store.refresh(binding, coverage, denied), false)
  assert.equal(store.read(binding), undefined)
})

test('credential errors and malformed JSON stay private, slow OAuth cannot start a late fetch', async () => {
  let calls = 0
  const run = accessToken => microsoftSchedule({ binding, mailbox, accessToken, timeoutMs: 20,
    request: async () => { calls++; return new Response('private') },
  })({ binding, coverage })
  await assert.rejects(run(async () => { throw new Error('private') }), unavailable)
  await assert.rejects(run(async () => 'secret'), unavailable)
  const slow = new Promise(resolve => setTimeout(resolve, 50, 'late'))
  await assert.rejects(run(() => slow), { name: 'TimeoutError' })
  await slow
  assert.equal(calls, 1)
})
