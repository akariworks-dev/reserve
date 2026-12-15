import test from 'node:test'
import assert from 'node:assert/strict'
import { createReservationEngine, createReserve } from '@akariworks/reserve'
import { memoryStorage } from '@akariworks/reserve-testing'
import { catalog, clock, stage, visits } from './fixtures.js'

const plan = visits([stage])
const ref = ({ id, revision }) => ({ id, revision })
const later = '2032-01-05T11:00:00Z'

function setup(options = {}) {
  let now = clock()
  const storage = memoryStorage(catalog())
  const engine = (extra = {}) =>
    createReservationEngine({
      storage,
      actor: 'buyer',
      clock: () => now,
      pendingMs: 1000,
      ...options,
      ...extra,
    })
  return {
    api: engine(),
    engine,
    storage,
    set: (value) => {
      now = value
    },
  }
}

test('expiry is exclusive, releases capacity and quota without mutating receipts', async () => {
  const { api, storage, set } = setup({ maxActivePerOwner: 1 })
  const input = { plan, key: 'create' }
  const first = await api.bookings.create(input)
  assert.equal(first.expiresAt, clock() + 1000)
  assert.equal(storage.inspect().events[0].expiresAt, first.expiresAt)
  set(first.expiresAt - 1)
  assert.equal((await api.availability.evaluate({ plan })).available, false)
  set(first.expiresAt)
  assert.equal((await api.bookings.get({ id: first.id })).status, 'expired')
  assert.deepEqual(await api.bookings.create(input), first)
  await assert.rejects(api.bookings.confirm({ ...ref(first), key: 'late' }), {
    code: 'pending_expired',
  })
  assert.equal((await api.availability.evaluate({ plan })).available, true)
  const replacement = await api.bookings.create({ plan, key: 'again' })
  assert.notEqual(replacement.id, first.id)
  assert.equal(storage.inspect().events.length, 2)
})

test('conversion starts an independent window and confirmation removes it', async () => {
  const { api, set } = setup({ holdMs: 5000 })
  const hold = await api.holds.create({ key: 'hold', plan })
  assert.equal(hold.expiresAt, clock() + 5000)
  set(hold.expiresAt - 1)
  const pending = await api.holds.convert({ ...ref(hold), key: 'convert' })
  assert.equal(pending.expiresAt, hold.expiresAt + 999)
  set(pending.expiresAt - 1)
  const confirmed = await api.bookings.confirm({ ...ref(pending), key: 'confirm' })
  assert.equal(confirmed.expiresAt, null)
  set(pending.expiresAt)
  assert.equal((await api.bookings.get({ id: hold.id })).status, 'confirmed')
  assert.equal((await api.availability.evaluate({ plan })).available, false)
})

test('rescheduling a pending visit preserves its earlier deadline in preview and write', async () => {
  const { api, set, engine } = setup()
  const first = await api.bookings.create({ plan, key: 'a' })
  set(clock() + 900)
  const input = { ...ref(first), startTime: later }
  assert.equal((await api.bookings.previewReschedule(input)).expiresAt, first.expiresAt)
  const moved = await api.bookings.reschedule({ ...input, key: 'b' })
  assert.equal(moved.expiresAt, first.expiresAt)
  set(first.expiresAt)
  const restore = { ...ref(moved), startTime: stage.startTime, key: 'restore' }
  await assert.rejects(api.bookings.reschedule(restore), { code: 'pending_expired' })
  const restored = await engine({ allowExpiredReschedule: true }).bookings.reschedule(restore)
  assert.equal(restored.expiresAt, first.expiresAt + 1000)
})

test('returning from confirmed to pending starts a fresh window', async () => {
  const { api, set } = setup({ rescheduleStatus: 'pending' })
  const first = await api.bookings.create({ plan, key: 'a' })
  const confirmed = await api.bookings.confirm({ ...ref(first), key: 'b' })
  set(clock() + 5000)
  const moved = await api.bookings.reschedule({ ...ref(confirmed), startTime: later, key: 'c' })
  assert.equal(moved.expiresAt, clock() + 6000)
})

test('start cutoff and timeout choose the earlier instant', async () => {
  for (const [remaining, expected] of [
    [500, 500],
    [2000, 1000],
  ]) {
    const { api, set } = setup({ pendingUntil: 'start' })
    const now = Date.parse(stage.startTime) - remaining
    set(now)
    assert.equal((await api.bookings.create({ plan, key: 'a' })).expiresAt, now + expected)
  }
})

test('only host rules control expiration and a trusted request can confirm', async () => {
  const storage = memoryStorage(catalog())
  const reserve = createReserve({ storage: () => storage, clock, rules: { pendingMs: 1000 } })
  const identity = { scope: 'clinic', principal: 'buyer' }
  const guest = reserve.forRequest({
    ...identity,
    transitionPolicies: [({ action }) => action !== 'confirm'],
  })
  await assert.rejects(guest.bookings.create({ plan, key: 'a', pendingMs: 90000 }), {
    code: 'unknown_field',
  })
  const first = await guest.bookings.create({ plan, key: 'a' })
  const confirm = { ...ref(first), key: 'confirm' }
  await assert.rejects(guest.bookings.confirm(confirm), { code: 'transition_denied' })
  const worker = reserve.forRequest({
    ...identity,
    owner: 'buyer',
    principal: 'worker',
    grants: { actForOwner: true },
  })
  assert.equal((await worker.bookings.confirm(confirm)).status, 'confirmed')
})

test('unsafe timestamps roll back instead of persisting an imprecise deadline', async () => {
  const { api, storage } = setup({ pendingMs: Number.MAX_SAFE_INTEGER })
  await assert.rejects(api.bookings.create({ plan, key: 'a' }), { code: 'invalid_clock' })
  assert.equal(storage.inspect().events.length, 0)
})
