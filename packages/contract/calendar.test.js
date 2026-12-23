import assert from 'node:assert/strict'
import test from 'node:test'
import { createReserve } from '@akariworks/reserve'
import { memoryStorage } from '@akariworks/reserve-testing'
import { toSnapshot, createCalendarStore } from '@akariworks/reserve-calendar'
import { catalog, clock, query, stage, visits } from './fixtures.ts'

const binding = { scope: 'clinic', bindingId: 'room-v1', resource: 'pool', code: 'room', maxAgeMs: 100 }
const start = Date.parse(stage.startTime)
const end = start + 3600000
const coverage = { from: Date.parse('2032-01-01'), to: Date.parse('2032-01-10') }
const batch = {
  scope: 'clinic', bindingId: 'room-v1', version: '1', asOf: clock(),
  complete: true, coverage, busy: [{ start, end }],
}
const unavailable = { code: 'calendar_unavailable' }
function request(data) {
  const store = memoryStorage(catalog())
  return createReserve({
    storage: () => store, clock, constraints: { requiredCalendars: [{ code: binding.code, maxAgeMs: binding.maxAgeMs }] },
  }).forRequest({ scope: binding.scope, principal: 'patient', providers: [toSnapshot(binding, data)] })
}

test('calendar blocks the shared pool in search and checkout until the exclusive end', async () => {
  const api = request(batch)
  const [offer] = await api.availability.search(query)
  assert.equal(offer.startTime, new Date(end).toISOString())
  await assert.rejects(api.holds.create({ key: 'busy', plan: visits([stage]) }), { code: 'slot_taken' })
  await api.holds.create({ key: 'free', plan: offer.plan })
})

test('only a complete empty result can establish free time for this binding', async () => {
  const empty = { ...batch, busy: [] }
  for (const change of [
    { complete: false }, { scope: 'other' }, { bindingId: 'room-v0' },
    { coverage: null }, { busy: [{ start, end: start }] }, { busy: [{ start, end: Infinity }] },
  ]) assert.throws(() => toSnapshot(binding, { ...empty, ...change }), unavailable)
  await request(empty).bookings.create({ key: 'free', plan: visits([stage]) })
})

test('engine rejects insufficient coverage, expired and future observations', async () => {
  for (const change of [
    { coverage: { from: start + 1, to: end } }, { asOf: clock() - 101 }, { asOf: clock() + 1 },
  ]) {
    const api = request({ ...batch, ...change, busy: [] })
    await assert.rejects(api.availability.search(query), unavailable)
    await assert.rejects(api.holds.create({ key: 'missing', plan: visits([stage]) }), unavailable)
  }
})

test('clip to coverage and discard provider metadata and resource overrides', () => {
  const busy = [
    { start: start - 1, end: end + 1, resource: 'staff1', title: 'private' },
    { start: end, end: end + 1 },
  ]
  const result = toSnapshot(binding, { ...batch, coverage: { from: start, to: end }, busy })
  assert.deepEqual(result.intervals, [{ resource: 'pool', blockedStart: start, blockedEnd: end }])
})

function setup(options = {}) {
  const store = createCalendarStore({ clock, ...options })
  store.bind(binding)
  return store
}

test('publish all pages together and retry only the failed cursor', async () => {
  const store = setup()
  const calls = []
  await store.refresh(binding, coverage, async ({ cursor }) => {
    calls.push(cursor)
    assert.equal(store.read(binding), undefined)
    if (!cursor) return { ...batch, complete: false, cursor: 'two' }
    if (calls.length === 2) return { retryAfterMs: 0 }
    return { ...batch, busy: [{ start: end, end: end + 1 }] }
  })
  assert.deepEqual(calls, [undefined, 'two', 'two'])
  const copy = store.read(binding)
  assert.equal(copy.intervals.length, 2)
  copy.intervals.length = 0
  assert.equal(store.read(binding).intervals.length, 2)
})

test('incomplete or inconsistent imports preserve the original expiry', async () => {
  let now = clock()
  const store = setup({ clock: () => now, maxPages: 2, retries: 1 })
  await store.refresh(binding, coverage, async () => batch)
  now += 90
  for (const invalid of [
    { ...batch, coverage: { from: start, to: end } },
    { ...batch, version: 'different' },
    { ...batch, complete: false, cursor: 'two' },
    { ...batch, complete: false, cursor: 'three' },
    { ...batch, complete: false },
    { retryAfterMs: 0 },
    { retryAfterMs: 500 },
  ]) {
    await assert.rejects(store.refresh(binding, coverage, async ({ cursor }) =>
      cursor ? invalid : { ...batch, complete: false, cursor: 'two' }), unavailable)
    assert.equal(store.read(binding).asOf, clock())
  }
  now += 11
  assert.equal(store.read(binding), undefined)
})

test('invalidating a binding wakes all retry waits without another provider call', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const action of ['revoke', 'replace', 'provider']) {
    const store = setup()
    let calls = 0
    const pending = Array.from({ length: 3 }, () => store.refresh(binding, coverage, async () => {
      calls++
      return { retryAfterMs: 100 }
    }))
    await new Promise(resolve => setImmediate(resolve))
    if (action === 'replace') store.bind({ ...binding, bindingId: 'v2' })
    else if (action === 'provider') await store.refresh(binding, coverage, async () => ({ revoked: true }))
    else store.revoke(binding)
    store.bind(binding)
    await store.refresh(binding, coverage, async () => batch)
    const result = await Promise.race([Promise.all(pending), new Promise(resolve => setImmediate(resolve))])
    assert.deepEqual(result, [false, false, false], action)
    t.mock.timers.tick(100)
    assert.equal(calls, 3)
    assert.equal(store.read(binding).version, batch.version)
  }
})

test('later publication wins and a replacement fences old responses', async () => {
  const store = setup()
  const slow = Promise.withResolvers()
  const first = store.refresh(binding, coverage, () => slow.promise)
  await store.refresh(binding, coverage, async () => ({ ...batch, version: 'new' }))
  slow.resolve(batch)
  assert.equal(await first, false)
  assert.equal(store.read(binding).version, 'new')
  const pending = store.refresh(binding, coverage, async () => batch)
  const replacement = { ...binding, bindingId: 'v2' }
  store.bind(replacement)
  assert.equal(await pending, false)
  assert.equal(store.read(binding), undefined)
  assert.equal(store.read(replacement), undefined)
  await assert.rejects(store.refresh(binding, coverage, async () => batch), unavailable)
})

test('scopes isolate identical IDs and revoked access clears only the affected scope', async () => {
  const store = setup()
  const other = { ...binding, scope: 'other' }
  store.bind(other)
  await store.refresh(other, coverage, async () => ({ ...batch, scope: 'other', busy: [] }))
  await store.refresh(binding, coverage, async () => batch)
  const stale = store.refresh(binding, coverage, async () => batch)
  store.revoke(binding)
  assert.equal(await stale, false)
  assert.equal(store.read(binding), undefined)
  assert.deepEqual(store.read(other).intervals, [])
  assert.equal(await store.refresh(other, coverage, async () => ({ revoked: true })), false)
  assert.equal(store.read(other), undefined)
})

test('checkout observes new busy time from a second source after search', async () => {
  const store = setup()
  const second = { ...binding, code: 'leave', bindingId: 'leave-1' }
  store.bind(second)
  const bindings = [binding, second]
  const storage = memoryStorage(catalog())
  const reserve = createReserve({ clock, storage: () => storage, constraints: { requiredCalendars: bindings.map(({ code, maxAgeMs }) => ({ code, maxAgeMs })) } })
  const api = () => reserve.forRequest({ scope: binding.scope, principal: 'patient',
    providers: bindings.map(item => store.read(item)).filter(Boolean) })
  for (const item of bindings)
    await store.refresh(item, coverage, async () => ({ ...batch, bindingId: item.bindingId, busy: [] }))
  const [offer] = await api().availability.search(query)
  await store.refresh(second, coverage, async () => ({ ...batch, bindingId: second.bindingId }))
  await assert.rejects(api().holds.create({ key: 'conflict', plan: offer.plan }), { code: 'slot_taken' })
  store.revoke(second)
  await assert.rejects(api().availability.search(query), unavailable)
})

test('explicit Warsaw midnight offsets preserve 23 and 25 hour days', () => {
  for (const [from, to, hours] of [
    ['2026-03-29T00:00+01:00', '2026-03-30T00:00+02:00', 23],
    ['2026-10-25T00:00+02:00', '2026-10-26T00:00+01:00', 25],
  ]) {
    const start = Date.parse(from), end = Date.parse(to)
    const [row] = toSnapshot(binding, { ...batch, coverage: { from: start, to: end }, busy: [{ start, end }] }).intervals
    assert.equal(row.blockedEnd - row.blockedStart, hours * 3600000)
  }
})

test('late revocation from an old credential cannot erase a newer successful refresh', async () => {
  const store = setup()
  const delayed = Promise.withResolvers()
  const pending = store.refresh(binding, coverage, () => delayed.promise)
  await store.refresh(binding, coverage, async () => batch)
  delayed.resolve({ revoked: true })
  assert.equal(await pending, false)
  assert.equal(store.read(binding)?.version, batch.version)
  store.revoke(binding)
  assert.equal(store.read(binding), undefined)
})

test('an expired refresh never requests another page', async () => {
  let now = clock()
  const store = setup({ clock: () => now })
  let calls = 0
  await assert.rejects(store.refresh(binding, coverage, async () => {
    now += 101
    return ++calls === 1 ? { ...batch, complete: false, cursor: 'two' } : batch
  }), unavailable)
  assert.equal(calls, 1)
})

test('mutating a read cannot change stored coverage or busy intervals', async () => {
  const store = setup()
  await store.refresh(binding, coverage, async () => batch)
  const copy = store.read(binding)
  copy.intervals[0].resource = 'other'
  copy.coverage.to = 0
  assert.deepEqual(store.read(binding), toSnapshot(binding, batch))
})
