import test from 'node:test'
import assert from 'node:assert/strict'
import { createReserve } from '@akariworks/reserve'
import { createReservationEngine } from '@akariworks/reserve/adapter'
import { memoryStorage } from '@akariworks/reserve-testing'
import { catalog, clock, stage, visits } from './fixtures.ts'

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
      ...options,
      ...extra,
      settings: { pendingMs: 1000, ...options.settings, ...extra.settings },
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
  const { api, storage, set } = setup({ constraints: { maxActivePerOwner: 1 } })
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
  const { api, set } = setup({ settings: { holdMs: 5000 } })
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
  const { api, set } = setup({ settings: { rescheduleStatus: 'pending' } })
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
    const { api, set } = setup({ settings: { pendingUntil: 'start' } })
    const now = Date.parse(stage.startTime) - remaining
    set(now)
    assert.equal((await api.bookings.create({ plan, key: 'a' })).expiresAt, now + expected)
  }
})

test('only host rules control expiration and a trusted request can confirm', async () => {
  const storage = memoryStorage(catalog())
  const reserve = createReserve({ storage: () => storage, clock, settings: { pendingMs: 1000 } })
  const identity = { scope: 'clinic', principal: 'buyer' }
  const guest = reserve.forRequest({
    ...identity,
    policies: { transition: [{ code: 'staff_confirmation', allows: ({ action }) => action !== 'confirm' }] },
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

test('a second clock rewind stops availability after one reread', async () => {
  const { engine, storage, set } = setup()
  let reads = 0
  storage.busy = async () => {
    assert.ok(++reads <= 2)
    set(clock() - reads)
    return []
  }
  await assert.rejects(engine().availability.evaluate({ plan }), { code: 'invalid_clock' })
  assert.equal(reads, 2)
})

test('unsafe and out-of-range pending deadlines roll back before persistence', async () => {
  const max = 8_640_000_000_000_000
  for (const pendingMs of [max + 1 - clock(), Number.MAX_SAFE_INTEGER]) {
    const { api, storage } = setup({ settings: { pendingMs } })
    await assert.rejects(api.bookings.create({ plan, key: 'a' }), { code: 'invalid_clock' })
    assert.equal(storage.inspect().events.length, 0)
  }
  const { api } = setup({ settings: { pendingMs: max - clock() } })
  assert.equal((await api.bookings.create({ plan, key: 'a' })).expiresAt, max)
})

test('one millisecond windows expire on the next tick even with an active hold', async () => {
  const { api, set } = setup({ settings: { pendingMs: 1 } })
  const held = await api.holds.create({ plan, key: 'hold' })
  const booking = await api.holds.convert({ ...ref(held), key: 'convert' })
  assert.equal(booking.expiresAt, clock() + 1)
  assert.ok(booking.expiresAt < held.expiresAt)
  set(booking.expiresAt)
  await assert.rejects(api.bookings.confirm({ ...ref(booking), key: 'late' }), {
    code: 'pending_expired',
  })
  assert.equal((await api.availability.evaluate({ plan })).available, true)
})

test('moving an older pending booking applies a new window without extending it on later moves', async () => {
  const { api, engine, set } = setup()
  const legacy = engine({ settings: { pendingMs: undefined } })
  const old = await legacy.bookings.create({ plan, key: 'old' })
  assert.equal(old.expiresAt, null)
  set(clock() + 5000)
  assert.equal((await api.bookings.get({ id: old.id })).expiresAt, null)
  const moved = await api.bookings.reschedule({ ...ref(old), startTime: later, key: 'move' })
  assert.equal(moved.expiresAt, clock() + 6000)
  set(clock() + 5999)
  const back = await engine({ settings: { pendingMs: 60000 } }).bookings.reschedule({
    ...ref(moved), startTime: stage.startTime, key: 'back',
  })
  assert.equal(back.expiresAt, moved.expiresAt)
})

test('holds, pending deadlines and notice use the earliest visit even when its pool comes last', async () => {
  const seed = catalog()
  Object.assign(seed.services[0], { bufferTimeBefore: 15, bufferTimeAfter: 10 })
  const start = Date.parse(stage.startTime)
  let now = start - 60000
  const storage = memoryStorage(seed)
  const api = createReservationEngine({
    storage, actor: 'buyer', clock: () => now,
    settings: { pendingUntil: 'start', holdMs: 120000 },
    constraints: { cancellationNoticeMinutes: 1, rescheduleNoticeMinutes: 1 },
  })
  const reversed = visits([{ ...stage, startTime: later }, stage])
  reversed.steps[1].resourceIds.push('staff1')
  const hold = await api.holds.create({ plan: reversed, key: 'hold' })
  assert.equal(hold.expiresAt, start)
  const booked = await api.holds.convert({ ...ref(hold), key: 'buy' })
  assert.equal(booked.expiresAt, start)
  const move = { ...ref(booked), startTime: later }
  assert.equal((await api.bookings.previewReschedule(move)).expiresAt, Date.parse(later))
  now++
  await assert.rejects(api.bookings.reschedule({ ...move, key: 'late' }), { code: 'notice_required' })
  await assert.rejects(api.bookings.cancel({ ...ref(booked), key: 'cancel' }), { code: 'notice_required' })
  assert.equal(storage.inspect().events.length, 2)
})

test('advisory and locked moves expose the same proposed deadline for every candidate', async () => {
  const seen = []
  const { api } = setup({
    settings: { pendingUntil: 'start', pendingMs: undefined },
    policies: { transition: [{
      code: 'deadline', actions: ['reschedule'],
      allows({ proposed }) {
        const first = Math.min(...proposed.lines.map(line => Date.parse(line.startTime)))
        assert.equal(proposed.expiresAt, first)
        seen.push(first)
        return true
      },
    }] },
  })
  const booked = await api.bookings.create({ plan, key: 'create' })
  const target = visits([{ ...stage, startTime: '2032-01-05T13:00:00Z' }, { ...stage, startTime: later }])
  await api.availability.search({
    serviceId: 'visit', resources: { allOf: ['staff0'] },
    range: { from: '2032-01-05', to: '2032-01-06' },
    excludeReservationId: booked.id, projection: 'summary',
  })
  assert.ok(new Set(seen).size > 1)
  seen.length = 0
  assert.equal((await api.availability.evaluate({ plan: target, excludeReservationId: booked.id })).available, true)
  const move = { ...ref(booked), plan: target }
  await api.bookings.previewReschedule(move)
  await api.bookings.reschedule({ ...move, key: 'move' })
  assert.deepEqual(seen, Array(3).fill(Date.parse(later)))
})

test('a one millisecond lock wait invalidates notice without recording the command', async () => {
  const store = memoryStorage(catalog())
  const edge = Date.parse(stage.startTime) - 60000
  let now = edge
  let waiting = false
  const storage = {
    ...store,
    transaction: run => store.transaction(tx => run({
      ...tx,
      async lock(...args) {
        const locked = await tx.lock(...args)
        if (waiting) now++
        return locked
      },
    })),
  }
  const api = createReservationEngine({
    storage, actor: 'buyer', clock: () => now,
    constraints: { rescheduleNoticeMinutes: 1 },
  })
  const booked = await api.bookings.create({ plan, key: 'create' })
  const move = { ...ref(booked), startTime: later }
  await api.bookings.previewReschedule(move)
  waiting = true
  await assert.rejects(api.bookings.reschedule({ ...move, key: 'move' }), { code: 'notice_required' })
  assert.equal(now, edge + 1)
  assert.equal(store.inspect().events.length, 1)
  assert.equal((await api.bookings.get({ id: booked.id })).revision, booked.revision)
})

test('quota uses the decision clock and counts each projected visit once across all lines', async () => {
  const { storage, engine, set } = setup()
  const expiry = clock() + 1000
  const lines = [{ endTime: new Date(expiry).toISOString() }, { endTime: later }, { endTime: later }]
  storage.ownerClaims = async () => assert.fail('unexpected full read')
  storage.ownerActivity = async (actor, now) => {
    assert.equal(actor, 'buyer')
    assert.ok(now <= expiry)
    set(expiry)
    return [
      { id: 'expired', status: 'held', expiresAt: expiry, lines },
      { id: 'finished', status: 'confirmed', expiresAt: null, lines: lines.slice(0, 1) },
      { id: 'cancelled', status: 'cancelled', expiresAt: null, lines },
      { id: 'live', status: 'confirmed', expiresAt: null, lines },
    ]
  }
  const check = limit => engine({ constraints: { maxActivePerOwner: limit } }).availability.evaluate({ plan })
  assert.deepEqual(await check(2), { available: true })
  assert.deepEqual(await check(1), { available: false, reason: 'owner_limit' })
})
