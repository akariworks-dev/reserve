import assert from 'node:assert/strict'
import { createReserve } from '@akariworks/reserve'
import { memoryStorage } from '@akariworks/reserve-testing'
import { catalog, clock } from './fixtures.ts'

const days = 90
const starts = 8 * 60 - 60 + 1
for (const active of [100, 1, 0]) {
  const seed = catalog(100)
  const staff = seed.resources.slice(0, 100)
  // Put the eligible staff last so unsuccessful groups still have to be considered.
  for (const [i, resource] of staff.entries()) resource.active = i >= 100 - active
  const store = memoryStorage(seed)
  const samples: number[] = []
  let candidates = 0, evaluations = 0
  const { availability } = createReserve({
    storage: () => store, clock, settings: { slotStepMinutes: 1 },
    observe(event) {
      if (event.kind === 'operation' && event.query?.kind === 'search') {
        samples.push(event.durationMs)
        candidates = event.query.candidates
        evaluations = event.query.evaluations
      }
    },
  }).forRequest({ scope: 'clinic', principal: 'customer', timezone: 'UTC' })
  for (let run = 0; run < 6; run++) {
    const rows = await availability.search({
      serviceId: 'visit', projection: 'summary', resources: { anyOf: staff.map(r => r.id) },
      range: { from: '2032-01-05', to: '2032-04-04' },
    })
    assert.equal(rows.length, days)
    for (const row of rows) {
      assert.equal(row.slotCount, active ? starts : 0)
      assert.equal(row.firstAvailableAt, active ? row.date + 'T09:00:00.000Z' : null)
    }
  }
  assert.equal(samples.length, 6)
  const medianMs = samples.slice(1).sort((a, b) => a - b)[2]
  console.log(JSON.stringify({ active, candidates, evaluations, medianMs }))
}

// A shared outage settles every team. Individual outages require a retry.
for (const [resource, hours] of [['pool', 1], ['pool', 8], ['staff', 1]] as const) {
  const store = memoryStorage(catalog(100))
  const rows = Array.from({ length: 7 }, (_, i) => {
    const blockedStart = Date.parse('2032-01-05T09:00Z') + i * 86_400_000
    return { units: 1, blockedStart, blockedEnd: blockedStart + hours * 3600000 }
  }).flatMap(interval => resource === 'pool'
    ? [{ ...interval, resource }]
    : Array.from({ length: 100 }, (_, i) => ({ ...interval, resource: 'staff' + i })))
  store.busy = async () => rows
  const samples: number[] = []
  let candidates = 0
  const { availability } = createReserve({
    storage: () => store, clock, settings: { slotStepMinutes: 1 },
    observe(event) {
      if (event.kind === 'operation' && event.query?.kind === 'search') {
        samples.push(event.durationMs)
        candidates = event.query.candidates
      }
    },
  }).forRequest({ scope: 'clinic', principal: 'customer', timezone: 'UTC' })
  for (let run = 0; run < 6; run++) {
    const summary = await availability.search({
      serviceId: 'visit', projection: 'summary',
      resources: { anyOf: Array.from({ length: 100 }, (_, i) => 'staff' + i) },
      range: { from: '2032-01-05', to: '2032-01-12' },
    })
    assert.equal(summary.length, 7)
    for (const day of summary) assert.equal(day.slotCount, Math.max(0, starts - hours * 60))
    const retries = resource === 'staff' ? 99 * hours * 60 : 0
    assert.equal(candidates, 7 * (starts + retries))
  }
  console.log({ resource, hours, candidates, medianMs: samples.slice(1).sort((a, b) => a - b)[2] })
}
