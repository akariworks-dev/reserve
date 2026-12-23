// Local cost of publishing and reading a rolling window, without provider I/O.
import assert from 'node:assert/strict'
import { createReserve } from '@akariworks/reserve'
import { importClaims } from '@akariworks/reserve/admin'
import { type Busy, type Storage } from '@akariworks/reserve/storage'
import { memoryStorage } from '@akariworks/reserve-testing'
import { createCalendarStore, toSnapshot } from '@akariworks/reserve-calendar'
import { catalog, clock, query, stage, visits } from './fixtures.ts'
import { range } from './planning-fixture.ts'
import { capacityProfile } from '../engine/dist/domain/capacity.js'

const coverage = { from: 0, to: 86400000 }
const busy = Array.from({ length: 100 }, (_, i) => ({ start: i * 600000, end: i * 600000 + 300000 }))
for (const size of [10, 100, 1000]) {
  const store = createCalendarStore()
  const bindings = Array.from({ length: size }, (_, i) => ({
    scope: 'clinic', code: 'staff' + i, bindingId: 'v1-' + i, resource: 'staff' + i, maxAgeMs: 60000,
  }))
  bindings.forEach(store.bind)
  const start = performance.now()
  for (const binding of bindings) {
    const ok = await store.refresh(binding, coverage, async () => ({
      scope: binding.scope, bindingId: binding.bindingId, version: '1', coverage, complete: true, busy,
    }))
    assert.ok(ok)
  }
  const published = performance.now()
  const count = bindings.reduce((total, b) => total + store.read(b)!.intervals.length, 0)
  assert.equal(count, size * busy.length)
  console.log({ size, count, publishMs: published - start, readMs: performance.now() - published })
}

// Compare equivalent 21-day blocks on a shared pool over a 30-day search.
const scope = 'clinic'
const binding = { scope, code: 'room', bindingId: 'v1', resource: 'pool', maxAgeMs: 100 }
const from = Date.parse(range.from)
const end = from + 21 * 86400000
const first = '2032-01-26T09:00:00.000Z'
const input = { ...query, range, resources: { allOf: ['staff0'] }, projection: 'first' as const }
const steps = [{ id: 'visit', serviceId: input.serviceId, resources: input.resources }]
const median = (ms: number[]) => +ms.sort((a, b) => a - b)[Math.floor(ms.length / 2)].toFixed(3)

for (const source of ['stay', 'claims', 'calendar'] as const) {
  const count = source === 'stay' ? 1 : 21 * 96
  const width = (end - from) / count
  const blocks = Array.from({ length: count }, (_, i) => ({
    start: from + i * width, end: from + (i + 1) * width,
  }))
  const store = memoryStorage(catalog())
  const external = source === 'calendar'
  const providers = external ? [toSnapshot(binding, {
    scope, bindingId: binding.bindingId, version: '1', asOf: clock(), complete: true,
    coverage: { from, to: Date.parse(range.to) }, busy: blocks,
  })] : []
  if (!external) {
    for (let i = 0; i < count; i += 500) {
      const claims = blocks.slice(i, i + 500).map(({ start, end }) => ({
        id: 'stay-' + start, status: 'confirmed' as const, actor: 'guest',
        lines: [{
          resource: 'pool', service: 'visit', units: 1, guestCount: 1,
          startTime: new Date(start).toISOString(), endTime: new Date(end).toISOString(),
          blockedStart: start, blockedEnd: end,
        }],
      }))
      const result = await importClaims(store, { claims, clock, pendingUntil: 'end', dryRun: false })
      assert.equal(result.inserted, claims.length)
    }
  }
  let reads = 0
  let readMs = 0
  let cached: Busy[] | undefined
  const measured: Storage = {
    ...store,
    async busy(...args) {
      reads++
      const start = performance.now()
      const rows = cached ?? await store.busy(...args)
      readMs = performance.now() - start
      if (args[1] === from && args[2] === Date.parse(range.to)) assert.equal(rows.length, external ? 0 : count)
      return rows
    },
  }
  const api = createReserve({
    storage: () => measured, clock, constraints: { requiredCalendars: external ? [{ code: binding.code, maxAgeMs: binding.maxAgeMs }] : [] },
  }).forRequest({ scope, principal: 'customer', providers })
  const { availability, bookings } = api
  const [offer] = await availability.search(input)
  assert.equal(offer.startTime, first)
  for (const mode of external ? ['live'] : ['live', 'preloaded']) {
    if (mode === 'preloaded') cached = await store.busy(['pool'], from, end, clock())
    const elapsed = [], read = []
    for (let i = -5; i < 31; i++) {
      reads = 0
      const start = performance.now()
      const offers = await availability.search(input)
      const ms = performance.now() - start
      assert.equal(reads, 1)
      assert.deepEqual(offers, [offer])
      if (i >= 0) { elapsed.push(ms); read.push(readMs) }
    }
    console.log({ source, count, mode, searchMs: median(elapsed), busyMs: median(read) })
  }
  cached = undefined
  const [plan] = await availability.findPlans({ range, steps, limit: 1 })
  assert.equal(plan.startTime, first)
  for (const expected of [false, true]) {
    const startTime = expected ? first : stage.startTime
    const plan = visits([{ ...stage, startTime }])
    const check = await availability.check({ serviceId: 'visit', resourceIds: ['staff0'], startTime })
    assert.equal(check.available, expected)
    assert.equal((await availability.evaluate({ plan })).available, expected)
  }
  await assert.rejects(bookings.create({ key: 'busy', plan: visits([stage]) }), { code: 'slot_taken' })
  await bookings.create({ key: 'free', plan: offer.plan })
}

// Isolate the same profile from storage, calendar capture and schedule expansion.
const entries = Array.from({ length: 21 * 96 }, (_, i) => ({
  blockedStart: from + i * 900000, blockedEnd: from + (i + 1) * 900000, units: 1,
}))
const build = [], lookup = []
for (let i = -20; i < 101; i++) {
  const start = performance.now()
  const peak = capacityProfile(entries)
  const ready = performance.now()
  let total = 0
  for (const { blockedStart } of entries) total += peak(blockedStart, blockedStart + 3600000)
  const done = performance.now()
  assert.equal(total, entries.length)
  if (i >= 0) { build.push(ready - start); lookup.push(done - ready) }
}
console.log({ entries: entries.length, buildMs: median(build), lookupBatchMs: median(lookup) })
