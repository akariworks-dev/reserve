import { validateCatalog, validateSchedules } from '@akariworks/reserve/admin'
import { bookingWindowPolicy } from '@akariworks/reserve/extensions'
import assert from 'node:assert/strict'
import test from 'node:test'
import { createReservationEngine } from '@akariworks/reserve/adapter'
import { memoryStorage } from '@akariworks/reserve-testing'
import { catalog, clock, query, stage, visits } from './fixtures.ts'

function setup(seed = catalog(), options = {}) {
  const storage = memoryStorage(seed)
  return { storage, ...createReservationEngine({ storage, clock, actor: 'alice', ...options }) }
}

test('only joined writes enter the transaction before input validation', async () => {
  for (const joined of [false, true]) {
    let calls = 0
    const storage = {
      joined,
      async transaction(run) {
        calls++
        return run({})
      },
    }
    const { bookings, holds, availability } = createReservationEngine({ storage, clock, actor: 'alice' })
    for (const write of [
      bookings.create, bookings.confirm, bookings.cancel, bookings.reschedule,
      holds.create, holds.convert, holds.release,
    ]) {
      for (const input of [{ unexpected: true }, { key: '' }]) {
        const before = calls
        await assert.rejects(write(input), { status: 400 })
        assert.equal(calls - before, joined ? 1 : 0)
      }
    }
    const before = calls
    await assert.rejects(availability.search({ unexpected: true }), { status: 400 })
    assert.equal(calls, before)
  }
})

test('required pool is enforced by search, holds and bookings for every staff member', async () => {
  const e = setup()
  const cmd = { key: 'a', plan: visits([stage]) }
  const created = await e.bookings.create(cmd)
  assert.deepEqual(await e.bookings.create(cmd), created)
  assert.equal(e.storage.inspect().events.length, 1)
  const other = { ...stage, resource: 'staff1' }
  await assert.rejects(e.bookings.create({ ...cmd, plan: visits([other]) }), { code: 'key_reused' })
  for (const create of [e.holds.create, e.bookings.create]) {
    await assert.rejects(create({ key: 'b', plan: visits([other]) }), { code: 'slot_taken' })
  }
  const [first] = await e.availability.search({ ...query, projection: 'first' })
  assert.equal(first.startTime, '2032-01-05T10:00:00.000Z')
  const confirmed = await e.bookings.confirm({ id: created.id, revision: created.revision, key: 'confirm' })
  await assert.rejects(e.bookings.cancel({ id: created.id, revision: created.revision, key: 'cancel' }), { code: 'stale_revision' })
  await e.bookings.cancel({ id: confirmed.id, revision: confirmed.revision, key: 'cancel' })
  assert.equal((await e.availability.search(query))[0].startTime, stage.startTime)
})

test('one range read across DST equals day queries, with no reads per day or group', async () => {
  const reads = []
  const e = setup({ ...catalog(), onRead: name => reads.push(name) }, { timezone: 'Europe/Warsaw' })
  const range = { from: '2032-03-27', to: '2032-03-30' }
  const all = await e.availability.search({ ...query, range })
  assert.deepEqual(reads, ['services', 'resources', 'busy'])
  const daily = []
  for (let d = 27; d < 30; d++) {
    daily.push(...await e.availability.search({ ...query, range: { from: '2032-03-' + d, to: '2032-03-' + (d+1) } }))
  }
  assert.deepEqual(all, daily)
  assert.equal(all[0].startTime, '2032-03-27T08:00:00.000Z')
  assert.equal(all.at(-1).endTime, '2032-03-29T15:00:00.000Z')
  assert.equal((await e.availability.search({ ...query, range, projection: 'days' })).length, 3)
  assert.equal((await e.availability.search({ ...query, range, projection: 'resources' })).length, 2)
})

test('hold conversion, expiry, actor isolation and rollback on outbox failure', async () => {
  let fail = false, now = clock()
  const e = setup({ ...catalog(), beforeEnqueue() { if (fail) throw Error('outbox') } }, { clock: () => now })
  const hold = await e.holds.create({ plan: visits([stage]), key: 'h' })
  const stranger = createReservationEngine({ storage: e.storage, clock, actor: 'bob' })
  await assert.rejects(stranger.holds.release({ id: hold.id, revision: hold.revision, key: 'r' }), { code: 'not_found' })
  const cmd = { id: hold.id, revision: hold.revision, plan: visits([stage]), key: 'buy' }
  fail = true
  await assert.rejects(e.holds.convert(cmd), /outbox/)
  assert.equal(e.storage.inspect().claims.get(hold.id).status, 'held')
  fail = false
  assert.equal((await e.holds.convert(cmd)).status, 'pending')
  const later = { ...stage, startTime: '2032-01-05T11:00Z' }
  const expiring = await e.holds.create({ plan: visits([later]), key: 'h2' })
  now = expiring.expiresAt
  await assert.rejects(e.holds.convert({ id: expiring.id, revision: expiring.revision, key: 'b2', plan: visits([later]) }), { code: 'hold_mismatch' })
  await e.bookings.create({ key: 'new', plan: visits([later]) })
})

test('concurrent writers never exceed pool capacity', async () => {
  const e = setup()
  const attempts = await Promise.allSettled(Array.from({ length: 20 }, (_, i) =>
    e.bookings.create({ key: String(i), plan: visits([stage]) })))
  assert.equal(attempts.filter(x => x.status === 'fulfilled').length, 1)
  assert.equal(attempts.filter(x => x.reason?.code === 'slot_taken').length, 19)
})

test('policies and service buffers apply on both paths', async () => {
  const seed = catalog()
  seed.services[0].bufferTimeAfter = 30
  const e = setup(seed)
  const booking = await e.bookings.create({ key: 'book', plan: visits([stage]) })
  assert.equal((await e.availability.search(query))[0].startTime, '2032-01-05T10:30:00.000Z')
  await e.bookings.reschedule({ id: booking.id, revision: booking.revision, key: 'move', plan: visits([{ ...stage, startTime: '2032-01-05T11:00Z' }]) })
  assert.equal((await e.availability.search(query))[0].startTime, stage.startTime)
  const denied = setup(seed, { policies: { booking: [bookingWindowPolicy({ maximumAdvanceMinutes: 60 })] } })
  assert.deepEqual(await denied.availability.search(query), [])
  await assert.rejects(denied.holds.create({ key: 'x', plan: visits([stage]) }), { code: 'policy_denied' })
})

test('overlapping stages and shifts use actual capacity at touching boundaries', async () => {
  const e = setup()
  const second = { ...stage, resource: 'staff1', startTime: '2032-01-05T09:30Z' }
  await assert.rejects(e.holds.create({ key: 'conflict', plan: visits([stage, second]) }), { code: 'slot_taken' })
  second.startTime = '2032-01-05T10:00Z'
  const hold = await e.holds.create({ key: 'hold', plan: visits([stage, second]) })
  await assert.rejects(e.holds.convert({ id: hold.id, revision: hold.revision, key: 'partial', plan: visits([stage]) }), { code: 'hold_mismatch' })
  await e.holds.release({ id: hold.id, revision: hold.revision, key: 'release' })
  await e.bookings.create({ key: 'full', plan: visits([stage, second]) })
  assert.equal((await e.availability.search(query))[0].startTime, '2032-01-05T11:00:00.000Z')
})

test('intersections, exceptions, flexible durations and per-guest capacity', async () => {
  const seed = catalog()
  seed.services[0].durationType = 'flexible'
  seed.resources[1].schedules[0].exceptions = [{ date: query.range.from }]
  seed.resources[2].capacityMode = 'per-guest'
  seed.resources[2].quantity = 2
  const e = setup(seed)
  assert.deepEqual(await e.availability.search({
    ...query, resources: { allOf: ['staff0', 'staff1'] },
  }), [])
  const [offer] = await e.availability.search(query)
  await e.bookings.create({ key: 'a', plan: visits([{ ...stage, guestCount: 2, endTime: offer.endTime }]) })
  assert.equal((await e.availability.search(query))[0].startTime, offer.endTime)
  await assert.rejects(e.availability.search({
    ...query, range: { from: '2032-01-01', to: '2033-01-01' },
  }), { code: 'invalid_range' })
})

test('calendar facts are immutable, and their freshness is checked on every decision', async () => {
  let now = clock()
  const provider = { code: 'staff', version: 'v1', asOf: now, maxAgeMs: 1000, intervals: [
    { resource: 'pool', blockedStart: Date.parse(stage.startTime), blockedEnd: Date.parse(stage.startTime) + 3600000 },
  ] }
  const e = setup(catalog(), { clock: () => now, providers: [provider] })
  provider.intervals.length = 0
  const results = await e.availability.search({ ...query, range: { ...query.range, to: '2032-01-12' } })
  assert.equal(results[0].startTime, '2032-01-05T10:00:00.000Z')
  await assert.rejects(e.bookings.create({ key: 'book', plan: visits([stage]) }), { code: 'slot_taken' })
  now += 1001
  await assert.rejects(e.availability.search(query), { code: 'calendar_unavailable' })
  await assert.rejects(e.holds.create({ key: 'hold', plan: results[0].plan }), { code: 'calendar_unavailable' })
})

test('no schedules cannot be bypassed via a direct command', async () => {
  const seed = catalog()
  for (const r of seed.resources) r.schedules = []
  const e = setup(seed)
  assert.deepEqual(await e.availability.search(query), [])
  await assert.rejects(e.bookings.create({ key: 'x', plan: visits([stage]) }), { code: 'outside_schedule' })
})

test('invalid generated claim and event IDs leave the command key available for retry', async () => {
  for (const invalid of ['', 'bad\0id', 'x'.repeat(129)]) {
    for (const sequence of [[invalid], ['claim', invalid]]) {
      const ids = [...sequence, 'retry', 'event']
      const { storage, bookings } = setup(catalog(), { newId: () => ids.shift() })
      const input = { key: 'create', plan: visits([stage]) }
      const before = storage.inspect()
      await assert.rejects(bookings.create(input), { code: 'invalid_input' })
      assert.deepEqual(storage.inspect(), before)
      const receipt = await bookings.create(input)
      assert.equal(receipt.id, 'retry')
      assert.equal(storage.inspect().events[0].eventId, 'event')
      assert.deepEqual(await bookings.create(input), receipt)
    }
  }
})

test('catalog and direct schedule validation reject malformed hours, dates and exceptions', () => {
  const slot = { day: 'mon', startTime: '09:00', endTime: '10:00' }
  for (const schedule of [
    null, { scheduleType: 'holiday' },
    ...[{ day: 'monx' }, { startTime: '9:00' }, { endTime: '24:00' }, { endTime: '09:00' }]
      .map(change => ({ scheduleType: 'recurring', recurringSlots: [{ ...slot, ...change }] })),
    { scheduleType: 'manual', manualSlots: [{ ...slot, date: '2032-02-31' }] },
    { scheduleType: 'manual', exceptions: [{ date: '2032-01-05', endDate: '2032-01-04' }] },
  ]) {
    const seed = catalog()
    seed.resources[0].schedules = [schedule]
    assert.throws(() => validateCatalog(seed), { code: 'invalid_schedule' })
    assert.throws(() => validateSchedules([schedule]), { code: 'invalid_schedule' })
  }
  validateSchedules([{ scheduleType: 'manual', manualSlots: [{ ...slot, date: '2032-01-05T12:00:00Z' }] }])
})
