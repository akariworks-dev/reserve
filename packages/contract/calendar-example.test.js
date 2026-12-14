import assert from 'node:assert/strict'
import test from 'node:test'
import { createReserve, requireCalendar } from '@akariworks/reserve'
import { memoryStorage } from '@akariworks/reserve-testing'
import { toSnapshot } from '../examples/calendar/snapshot.ts'
import { catalog, clock, query, stage, visits } from './fixtures.js'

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
    storage: () => store, clock, plugins: [requireCalendar(binding)],
  }).forRequest({ scope: binding.scope, principal: 'patient', providers: [toSnapshot(binding, data)] })
}

test('calendar example blocks the shared pool in search and checkout until the exclusive end', async () => {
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
