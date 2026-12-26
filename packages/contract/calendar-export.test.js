import { brokenBody } from './calendar-cleanup.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { calendarExport } from '@akariworks/reserve-calendar/export'
import { memoryStorage } from '@akariworks/reserve-testing'
import { createReserve } from '@akariworks/reserve'
import { PermanentDeliveryError } from '@akariworks/reserve/extensions'
import { catalog, clock, stage, visits } from './fixtures.ts'

const scope = 'clinic'
const binding = { scope, bindingId: 'room-map', resource: 'pool' }
const later = stage.startTime.replace('09:', '11:')
function setup(provider, intercept, rescheduleStatus = 'preserve') {
  const store = memoryStorage(catalog())
  const calls = []
  const rows = new Map()
  const google = provider === 'google'
  const request = async (url, init) => {
    const { method, headers } = init
    const path = new URL(url)
    assert.equal(path.origin, google ? 'https://www.googleapis.com' : 'https://graph.microsoft.com')
    assert.match(path.pathname, /\/calendars\/room%40test\/events/)
    assert.equal(init.redirect, 'error')
    assert.equal(headers.Authorization, 'Bearer token')
    const body = init.body && JSON.parse(init.body)
    calls.push({ method, url, body })
    const response = intercept?.(method, body, rows, calls)
    if (response) return response
    if (method === 'GET') {
      assert.ok(path.searchParams.get(google ? 'privateExtendedProperty' : '$filter'))
      return Response.json({ [google ? 'items' : 'value']: [...rows.values()] })
    }
    const id = method === 'POST' ? (body.id ?? body.transactionId) : path.pathname.split('/').pop()
    if (method !== 'POST') assert.equal(headers['If-Match'], '"original"')
    if (method === 'DELETE') {
      rows.delete(id)
      return new Response(null, { status: 204 })
    }
    assert.doesNotMatch(JSON.stringify(body), /private-patient|room-map|clinic|staff0|pool|visit|token/)
    assert.equal(google ? body.transparency : body.showAs, google ? 'transparent' : 'free')
    assert.equal(google ? body.visibility : body.sensitivity, 'private')
    if (method === 'POST') assert.match(id, /^[a-f0-9]{64}$/)
    rows.set(id, { ...body, id, [google ? 'etag' : '@odata.etag']: '"original"' })
    return Response.json({ id })
  }
  const plugin = calendarExport({ name: 'mirror', binding, provider, calendarId: 'room@test',
    storage: () => store, accessToken: async () => 'token', request })
  const reserve = createReserve({ clock, storage: () => store, delivery: { retryMs: 0 }, settings: { rescheduleStatus },
    plugins: [plugin], outbox: ['mirror'] })
  const { bookings } = reserve.forRequest({ scope, principal: 'private-patient' })
  const drain = async () => {
    const result = await reserve.outbox.drainOutbox({ scope })
    if (result.failures.length) throw result.failures[0].error
  }
  const create = async (steps = [stage]) => {
    const { id, revision } = await bookings.create({ key: 'create', plan: visits(steps) })
    await drain()
    assert.equal(calls.length, 0)
    return bookings.confirm({ id, revision, key: 'confirm' })
  }
  return { bookings, drain, create, calls, rows, deliver: plugin.consumers[0].deliver }
}

for (const provider of ['google', 'microsoft']) {
  test(provider + ' only mirrors committed confirmations, moves and cancellations', async () => {
    const { create, bookings, calls, drain, rows, deliver } = setup(provider)
    const receipt = await create()
    assert.equal(calls.length, 0)
    await drain()
    assert.equal(rows.size, 1)
    await deliver(receipt, { scope })
    assert.deepEqual(calls.map(c => c.method), ['GET', 'POST', 'GET'])
    const moved = await bookings.reschedule({ id: receipt.id, revision: receipt.revision, startTime: later, key: 'move' })
    await drain()
    assert.equal(calls.at(-1).method, 'PATCH')
    assert.match(calls.at(-1).body.start.dateTime, /T11:00/)
    await bookings.cancel({ id: moved.id, revision: moved.revision, key: 'cancel' })
    await drain()
    assert.equal(rows.size, 0)
    await deliver(receipt, { scope })
    assert.equal(rows.size, 0)
    assert.equal(calls.filter(c => c.method === 'POST').length, 1)
  })

  test(provider + ' keeps the export status when response cleanup fails', async () => {
    for (const status of [201, 400]) {
      const { create, drain, calls } = setup(provider, method => method === 'POST' && brokenBody(status))
      await create()
      if (status === 400) await assert.rejects(drain(), PermanentDeliveryError)
      else await drain()
      await drain()
      assert.deepEqual(calls.map(c => c.method), ['GET', 'POST'])
    }
  })

  test(provider + ' acknowledges a successful export without waiting for body cancellation', { timeout: 3000 }, async t => {
    const cleanup = Promise.withResolvers()
    t.after(() => cleanup.resolve())
    let cancelled = 0
    const { create, drain, calls } = setup(provider, method => method === 'POST' && new Response(
      new ReadableStream({ cancel() { cancelled++; return cleanup.promise } }), { status: 201 }))
    await create()
    await drain()
    await drain()
    assert.equal(cancelled, 1)
    assert.deepEqual(calls.map(c => c.method), ['GET', 'POST'])
  })

  test(provider + ' retries an interrupted multistep export with the same creation key', async () => {
    let count = 0
    const { create, calls, drain, rows } = setup(provider, method => {
      if (method === 'POST' && ++count === 2) return new Response(null, { status: 429 })
    })
    await create([stage, { ...stage, startTime: later }])
    await assert.rejects(drain(), /429/)
    assert.equal(rows.size, 1)
    await drain()
    const writes = calls.filter(c => c.method === 'POST')
    assert.equal(writes.length, 3)
    assert.deepEqual(writes[1].body, writes[2].body)
    assert.equal(rows.size, 2)
  })
}

test('out-of-scope events, cancelled jobs and incomplete Graph listings cannot write', async () => {
  const { create, deliver, calls } = setup('microsoft', () =>
    Response.json({ value: [], '@odata.nextLink': 'https://unrelated.test/events' }))
  const receipt = await create()
  await deliver(receipt, { scope: 'different' })
  await assert.rejects(deliver(receipt, { scope, signal: AbortSignal.abort() }), { name: 'AbortError' })
  assert.equal(calls.length, 0)
  await assert.rejects(deliver(receipt, { scope }), { code: 'calendar_unavailable' })
  assert.equal(calls.length, 1)
})

test('a pending move removes the previous mirror, refusing to delete a foreign event', async () => {
  const { create, bookings, drain, rows, calls } = setup('google', undefined, 'pending')
  const receipt = await create()
  await drain()
  await bookings.reschedule({ id: receipt.id, revision: receipt.revision, startTime: later, key: 'move' })
  rows.set('foreign', { id: 'foreign', etag: '"other"' })
  await assert.rejects(drain(), { code: 'calendar_unavailable' })
  assert.equal(rows.size, 2)
  assert.equal(calls.at(-1).method, 'GET')
})

test('changing the assigned resource removes its event after all pages have been checked', async () => {
  let paged = false
  const { create, bookings, calls, drain, rows } = setup('google', (method, _, events, requests) => {
    if (method === 'GET' && paged && !requests.at(-1).url.includes('pageToken=next'))
      return Response.json({ items: [], nextPageToken: 'next' })
  })
  const receipt = await create()
  await drain()
  paged = true
  const plan = visits([{ ...stage, service: 'other', startTime: later }])
  await bookings.reschedule({ id: receipt.id, revision: receipt.revision, plan, key: 'other' })
  await drain()
  assert.equal(rows.size, 0)
  assert.deepEqual(calls.slice(-3).map(c => c.method), ['GET', 'GET', 'DELETE'])
})

test('conflicting conditional updates are retried through the outbox after re-reading the event', async () => {
  let conflict = true
  const { create, bookings, calls, drain, rows } = setup('microsoft', method => {
    if (method === 'PATCH' && conflict) {
      conflict = false
      return new Response(null, { status: 412 })
    }
  })
  const receipt = await create()
  await drain()
  await bookings.reschedule({ id: receipt.id, revision: receipt.revision, startTime: later, key: 'move' })
  await assert.rejects(drain(), /412/)
  await drain()
  assert.deepEqual(calls.slice(-4).map(c => c.method), ['GET', 'PATCH', 'GET', 'PATCH'])
  assert.equal(rows.size, 1)
})

test('a pending move removes the confirmed event until reconfirmation', async () => {
  const { create, bookings, drain, rows } = setup('google', undefined, 'pending')
  const receipt = await create()
  await drain()
  const moved = await bookings.reschedule({ id: receipt.id, revision: receipt.revision, startTime: later, key: 'move' })
  await drain()
  assert.equal(rows.size, 0)
  await bookings.confirm({ id: moved.id, revision: moved.revision, key: 'confirm-again' })
  await drain()
  assert.equal(rows.size, 1)
})

test('an accepted but incomplete write is reconciled on the next delivery', async () => {
  let posts = 0
  const { create, drain, rows } = setup('microsoft', method => {
    if (method === 'POST' && ++posts === 1) return new Response(null, { status: 202 })
  })
  await create()
  await assert.rejects(drain(), /202/)
  await drain()
  assert.equal(rows.size, 1)
})
