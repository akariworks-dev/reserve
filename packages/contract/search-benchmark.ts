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

// Neither shared nor individual outages should require generating single starts.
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
    assert.equal(candidates, 0)
  }
  console.log({ resource, hours, candidates, medianMs: samples.slice(1).sort((a, b) => a - b)[2] })
  for (const projection of ['first', 'days', 'resources'] as const) {
    samples.length = 0
    for (let run = 0; run < 6; run++) {
      const rows = await availability.search({
        serviceId: 'visit', projection,
        resources: { anyOf: Array.from({ length: 100 }, (_, i) => 'staff' + i) },
        range: { from: '2032-01-05', to: '2032-01-12' },
      })
      const expected = { first: 1, days: 7, resources: 100 }
      assert.equal(rows.length, hours === 8 ? 0 : expected[projection])
      assert.ok(candidates <= (hours === 8 ? 0 : 100))
    }
    console.log({ resource, hours, projection, candidates, medianMs: samples.slice(1).sort((a, b) => a - b)[2] })
  }
}

// Compare short scans with repeated lookups against a year of manual shifts.
const date = (offset: number) => new Date(Date.UTC(2032, 0, 1 + offset)).toISOString().slice(0, 10)
const seed = catalog(10)
const staff = seed.resources.slice(0, 10)
for (const resource of staff) {
  resource.schedules = [{
    scheduleType: 'manual',
    manualSlots: Array.from({ length: 365 }, (_, i) => ({
      date: date(i), startTime: '09:00', endTime: '17:00',
    })),
  }]
}
const store = memoryStorage(seed)
const { availability } = createReserve({ storage: () => store, clock })
  .forRequest({ scope: 'clinic', principal: 'customer', timezone: 'UTC' })
for (const span of [1, 7, 8, 30, 90]) {
  const request = {
    serviceId: 'visit', projection: 'summary' as const, resources: { anyOf: staff.map(r => r.id) },
    range: { from: date(0), to: date(span) },
  }
  const samples = []
  for (let run = 0; run < 6; run++) {
    const start = performance.now()
    const rows = await availability.search(request)
    if (run) samples.push(performance.now() - start)
    assert.equal(rows.length, span)
    for (const row of rows) assert.equal(row.slotCount, 29)
  }
  console.log({ manualDays: span, medianMs: samples.sort((a, b) => a - b)[2] })
}

// Split shifts span both occurrences of 02:00 on the Warsaw autumn transition.
for (const timezone of ['UTC', 'Europe/Warsaw']) {
  for (const slotStepMinutes of [1, 10, 15, 20, 30]) {
    const seed = catalog(100)
    const staff = seed.resources.slice(0, 100)
    for (const [i, resource] of staff.entries()) {
      const startTime = '13:' + String(i % 60).padStart(2, '0')
      resource.schedules = [{
        scheduleType: 'manual',
        manualSlots: Array.from({ length: 7 }, (_, j) => j).flatMap(j => {
          const date = new Date(Date.UTC(2032, 9, 28 + j)).toISOString().slice(0, 10)
          return [{ date, startTime: '00:00', endTime: '05:00' }, { date, startTime, endTime: '17:00' }]
        }),
      }]
    }
    const store = memoryStorage(seed)
    const { availability } = createReserve({ storage: () => store, clock, settings: { slotStepMinutes } })
      .forRequest({ scope: 'clinic', principal: 'customer', timezone })
    const samples = []
    for (let run = 0; run < 6; run++) {
      const start = performance.now()
      const rows = await availability.search({
        serviceId: 'visit', projection: 'summary', resources: { anyOf: staff.map(r => r.id) },
        range: { from: '2032-10-28', to: '2032-11-04' },
      })
      if (run) samples.push(performance.now() - start)
      assert.equal(rows.length, 7)
      for (const row of rows) {
        const repeated = timezone === 'Europe/Warsaw' && row.date === '2032-10-31'
        // Starts staggered by one minute fill the entire afternoon.
        const morning = Math.floor((repeated ? 300 : 240) / slotStepMinutes) + 1
        assert.equal(row.slotCount, morning + 181)
      }
    }
    console.log({ splitShifts: timezone, slotStepMinutes, medianMs: samples.sort((a, b) => a - b)[2] })
  }
}
