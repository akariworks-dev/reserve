import test from 'node:test'
import assert from 'node:assert/strict'
import { createReservationEngine, requireCalendar } from '@akariworks/reserve'
import { memoryStorage } from '@akariworks/reserve-testing'
import { catalog, clock, stage, visits } from './fixtures.js'
import { previewAvailability } from './recurrence-availability.js'

const rule = { first: '2032-01-05', time: '09:00', timeZone: 'UTC', frequency: 'daily', count: 3 }
const plan = visits([stage])
const context = (seed = catalog()) => ({ storage: memoryStorage(seed), clock, actor: 'owner' })
const reasons = result => result.occurrences.map(row => row.reason ?? 'ok')
const next = { ...stage, resource: 'staff1', startTime: '2032-01-06T09:00:00Z' }

test('a different worker shares the booked pool, preview never writes or mutates the template', async () => {
  const ctx = context()
  await createReservationEngine(ctx).bookings.create({ key: 'existing', plan: visits([next]) })
  const before = ctx.storage.inspect()
  const original = structuredClone(plan)
  const result = await previewAvailability(ctx, { rule, plan })
  assert.equal(result.available, false)
  assert.deepEqual(reasons(result), ['ok', 'slot_taken', 'ok'])
  assert.deepEqual(ctx.storage.inspect(), before)
  assert.deepEqual(plan, original)
  const retry = await previewAvailability(ctx, { rule: { ...rule, exclude: ['2032-01-06'] }, plan })
  assert.equal(retry.available, true)
  assert.deepEqual(retry.occurrences.map(row => row.index), [0, 2])
})

test('prior multi-step visits consume capacity, rejected visits do not block later ones', async () => {
  const template = visits([stage, next])
  const ctx = context()
  const result = await previewAvailability(ctx, { rule, plan: template })
  assert.deepEqual(reasons(result), ['ok', 'slot_taken', 'ok'])
  assert.equal(result.occurrences[2].plan.steps[1].startTime, '2032-01-08T09:00:00.000Z')
  const seed = catalog()
  seed.resources.at(-1).quantity = 2
  assert.equal((await previewAvailability(context(seed), { rule, plan: template })).available, true)
  assert.equal(ctx.storage.inspect().claims.size, 0)
})

test('buffers end exclusively even across occurrences', async () => {
  for (const minutes of [60, 61]) {
    const seed = catalog()
    seed.services[0].bufferTimeAfter = minutes
    const template = visits([stage, { ...next, startTime: '2032-01-06T07:00:00Z' }])
    seed.resources[1].schedules[0].recurringSlots.forEach(slot => { slot.startTime = '07:00' })
    const result = await previewAvailability(context(seed), { rule, plan: template })
    assert.deepEqual(reasons(result), minutes === 60 ? ['ok', 'ok', 'ok'] : ['ok', 'slot_taken', 'ok'])
  }
})

test('quota counts accepted occurrences once per visit', async () => {
  const ctx = { ...context(), rules: { maxActivePerOwner: 2 } }
  assert.deepEqual(reasons(await previewAvailability(ctx, { rule, plan })), ['ok', 'ok', 'owner_limit'])
})

test('external busy time blocks a visit and incomplete coverage aborts the preview', async () => {
  const start = Date.parse(next.startTime)
  const source = {
    code: 'room', version: 'v1', maxAgeMs: 1000, asOf: clock(), coverage: 'complete',
    intervals: [{ resource: 'pool', blockedStart: start, blockedEnd: start + 3600000 }],
  }
  const ctx = { ...context(), providers: [source], plugins: [requireCalendar(source)] }
  assert.deepEqual(reasons(await previewAvailability(ctx, { rule, plan })), ['ok', 'slot_taken', 'ok'])
  source.coverage = { from: start - 86400000, to: start + 3600000 }
  await assert.rejects(previewAvailability(ctx, { rule, plan }), { code: 'calendar_unavailable' })
  assert.equal(ctx.storage.inspect().claims.size, 0)
})

test('guest demand carries across visits with per-guest capacity', async () => {
  const seed = catalog()
  Object.assign(seed.resources.at(-1), { quantity: 3, capacityMode: 'per-guest' })
  const template = visits([{ ...stage, guestCount: 2 }, { ...next, guestCount: 2 }])
  const result = await previewAvailability(context(seed), { rule, plan: template })
  assert.deepEqual(reasons(result), ['ok', 'slot_taken', 'ok'])
})

test('Warsaw opening hours follow local starts across the spring transition', async () => {
  const timezone = 'Europe/Warsaw'
  const ctx = { ...context(), timezone }
  const weekly = { ...rule, first: '2032-03-21', timeZone: timezone, frequency: 'weekly' }
  const result = await previewAvailability(ctx, { rule: weekly, plan })
  assert.equal(result.available, true)
  assert.deepEqual(result.occurrences.map(row => row.plan.steps[0].startTime), [
    '2032-03-21T08:00:00.000Z', '2032-03-28T07:00:00.000Z', '2032-04-04T07:00:00.000Z',
  ])
  const early = await previewAvailability(ctx, { rule: { ...weekly, time: '08:00' }, plan })
  assert.deepEqual(reasons(early), Array(3).fill('outside_schedule'))
})
