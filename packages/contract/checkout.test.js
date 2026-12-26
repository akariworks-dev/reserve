import test from 'node:test'
import assert from 'node:assert/strict'
import { createReservationEngine } from '@akariworks/reserve/adapter'
import { memoryStorage } from '@akariworks/reserve-testing'
import { catalog, clock, query, stage, visits } from './fixtures.ts'

const exact = { serviceId: 'visit', startTime: '2032-01-05T13:00:00+01:00', resourceIds: ['staff0'] }
const ref = ({ id, revision }) => ({ id, revision })

test('exact interval, authorized fixed duration, hold, conversion and move agree', async () => {
  const seed = catalog()
  seed.services[0].durationOverride = { min: 30, max: 90 }
  const storage = memoryStorage(seed)
  const options = { storage, actor: 'a', clock }
  const guest = createReservationEngine(options)
  const e = createReservationEngine({ ...options, allowDurationOverride: true })
  const input = { ...exact, durationMinutes: 45 }
  const stages = [{ ...stage, startTime: exact.startTime, durationMinutes: 45 }]
  await assert.rejects(guest.availability.check(input), { code: 'duration_forbidden' })
  await assert.rejects(guest.bookings.create({ plan: visits(stages), key: 'denied' }), { code: 'duration_forbidden' })
  await assert.rejects(e.availability.search({ ...query, durationMinutes: 15 }), { code: 'invalid_duration' })
  await assert.rejects(e.availability.check({ ...input, serviceId: 'other' }), { code: 'duration_forbidden' })
  const slot = await e.availability.check(input)
  assert.deepEqual(slot, { available: true, startTime: '2032-01-05T12:00:00.000Z', endTime: '2032-01-05T12:45:00.000Z' })
  const offers = await e.availability.search({ ...query, durationMinutes: 45 })
  assert.equal(offers.find(o => o.startTime === slot.startTime).endTime, slot.endTime)
  const hold = await e.holds.create({ plan: visits(stages), key: 'hold' })
  assert.deepEqual(await e.availability.check(input), { available: false, reason: 'slot_taken' })
  await assert.rejects(e.holds.convert({ ...ref(hold), key: 'buy', plan: visits([{ ...stage, startTime: slot.startTime }]) }),
    { code: 'hold_mismatch' })
  const receipt = await e.holds.convert({ ...ref(hold), key: 'buy', plan: visits(stages) })
  const equivalent = visits([{ ...stages[0], guestCount: 1, startTime: slot.startTime }])
  assert.deepEqual(await e.holds.convert({ ...ref(hold), key: 'buy', plan: equivalent }), receipt)
  const preview = { ...input, excludeReservationId: receipt.id }
  assert.deepEqual(await e.availability.check(preview), slot)
  const other = createReservationEngine({ ...options, actor: 'b' })
  await assert.rejects(other.availability.search({ ...query, excludeReservationId: receipt.id }), { code: 'not_found' })
  const moved = await e.bookings.reschedule({ ...ref(receipt), key: 'move',
    plan: visits([{ ...stages[0], startTime: '2032-01-05T12:15Z' }]) })
  assert.deepEqual(await e.bookings.reschedule({ ...ref(receipt), key: 'move',
    plan: visits([{ ...stages[0], guestCount: 1, startTime: '2032-01-05T13:15+01:00' }]) }), moved)
  assert.deepEqual((await storage.claim(moved.id)).lines.map(l => l.endTime),
    Array(2).fill('2032-01-05T13:00:00.000Z'))
})

test('time-only moves shift both endpoints and keep the result readable as a plan', async () => {
  const e = createReservationEngine({ storage: memoryStorage(catalog()), actor: 'a', clock })
  const plan = visits([{ ...stage, endTime: '2032-01-05T10:00Z' }])
  const booking = await e.bookings.create({ key: 'create', plan })
  const preview = startTime => e.bookings.previewReschedule({ ...ref(booking), startTime })
  const [step] = (await preview('2032-01-05T13:00+01:00')).plan.steps
  assert.equal(step.startTime, '2032-01-05T12:00:00.000Z')
  assert.equal(step.endTime, '2032-01-05T13:00:00.000Z')
  await assert.rejects(preview('9999-12-31T23:59Z'), { code: 'invalid_time' })
})

test('unknown fields and invalid instants never silently change the request', async () => {
  const e = createReservationEngine({ storage: memoryStorage(catalog()), actor: 'a', clock })
  const book = stage => e.bookings.create({ key: 'x', plan: visits([stage]) })
  await assert.rejects(book({ ...stage, staffDurationMinutes: 45 }), { code: 'unknown_field' })
  await assert.rejects(book({ ...stage, endTime: '2032-01-05T09:45Z' }), { code: 'end_time_mismatch' })
  for (const startTime of ['2032-02-31T11:00Z', '2032-01-05T09:00', '2032-01-05T24:00Z']) {
    await assert.rejects(e.availability.check({ ...exact, startTime }), { code: 'invalid_time' })
  }
  await assert.rejects(e.holds.convert({ key: 'x', id: 'missing', revision: 1, plan: visits([stage]) }), { code: 'not_found' })
  assert.equal((await book(stage)).status, 'pending')
})

test('a started pending visit releases its entire plan and cannot be confirmed later', async () => {
  let now = clock()
  const storage = memoryStorage(catalog())
  const e = createReservationEngine({ storage, actor: 'a', clock: () => now,
    settings: { pendingUntil: 'start', rescheduleStatus: 'pending' } })
  const visit = await e.bookings.create({ key: 'create', plan: visits([stage]) })
  const confirmed = await e.bookings.confirm({ ...ref(visit), key: 'confirm' })
  assert.equal(confirmed.expiresAt, null)
  const moved = await e.bookings.reschedule({ ...ref(confirmed), key: 'move', plan: visits([
    { ...stage, startTime: '2032-01-05T13:00Z' }, { ...stage, startTime: '2032-01-05T11:45Z' },
  ]) })
  assert.equal(moved.status, 'pending')
  assert.equal(moved.expiresAt, Date.parse('2032-01-05T11:45Z'))
  now = moved.expiresAt - 1
  assert.equal((await e.availability.check(exact)).available, false)
  now++
  assert.equal((await e.availability.check(exact)).available, true)
  await e.bookings.create({ key: 'new', plan: visits([{ ...stage, startTime: exact.startTime }]) })
  await assert.rejects(e.bookings.confirm({ ...ref(moved), key: 'late' }), { code: 'pending_expired' })
})

test('alternative teams share one range read, summaries count distinct starts and include closed days', async () => {
  const reads = []
  const seed = catalog(3)
  seed.resources[0].schedules[0].exceptions = [{ date: '2032-01-06' }]
  const storage = memoryStorage({ ...seed, onRead: key => reads.push(key) })
  const e = createReservationEngine({ storage, actor: 'a', clock })
  const input = { serviceId: 'visit', range: { from: '2032-01-05', to: '2032-01-07' }, alternatives: [
    { id: 'a', resources: ['staff0', 'staff1'] }, { id: 'b', resources: ['staff0', 'staff2'] },
  ] }
  assert.deepEqual(await e.availability.search({ ...input, projection: 'summary' }), [
    { date: input.range.from, slotCount: 29, firstAvailableAt: stage.startTime },
    { date: '2032-01-06', slotCount: 0, firstAvailableAt: null },
  ])
  assert.deepEqual(reads, ['services', 'resources', 'busy'])
  const teams = await e.availability.search({ ...input, projection: 'resources' })
  assert.deepEqual(teams.map(t => t.alternativeId), ['a', 'b'])
  await e.bookings.create({ key: 'other', plan: visits([{ ...stage, service: 'other', resource: 'staff1' }]) })
  assert.equal((await e.availability.search({ ...input, projection: 'first' }))[0].alternativeId, 'b')
  await assert.rejects(e.availability.search({ ...input, resources: query.resources }), { status: 400 })
})
