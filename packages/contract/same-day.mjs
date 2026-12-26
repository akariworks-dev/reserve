import { warmPool } from './pg-benchmark.mjs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { createReserve } from '@akariworks/reserve'
import { createPostgresStorage } from '@akariworks/reserve-postgres'
import { clock, stage, visits } from './fixtures.ts'
import { measureAttempt, sampleWaits } from './waitlist-diagnostics.ts'

export const scenarios = [
  { clients: 8, slots: 8, minutes: 60 },
  { clients: 96, slots: 96, minutes: 5 },
  { clients: 100, slots: 8, minutes: 60 },
  { clients: 100, slots: 1, minutes: 60 },
]
// Four two-hour cycles fill the 09:00–17:00 shift, including cleanup.
const cycle = [
  { offset: 0, duration: 5, bufferTimeAfter: 5 },
  { offset: 10, duration: 15, bufferTimeAfter: 5 },
  { offset: 30, duration: 30, bufferTimeAfter: 10 },
  { offset: 70, duration: 45, bufferTimeAfter: 5 },
]
export function bufferedSlot(slot) {
  const item = cycle[slot % cycle.length]
  return { ...item, offset: item.offset + 120 * Math.floor(slot / cycle.length) }
}

export const extendedScenarios = [
  scenarios[1],
  { clients: 16, slots: 16, buffered: true },
  { clients: 96, slots: 16, buffered: true },
  { clients: 96, slots: 1, minutes: 60 },
]
const variants = [
  { limit: 32, locking: 'resource', combineReads: false },
  { limit: 64, locking: 'resource', combineReads: false },
  { limit: 64, locking: 'resource-day', combineReads: false },
  { limit: 64, locking: 'resource-day', combineReads: true },
]

export function checkWave({ clients, slots, minutes, buffered }, start, attempts, allocations) {
  const wins = attempts.filter(a => a.id)
  assert.equal(attempts.length, clients)
  assert.equal(wins.length, slots, 'Expected one winner per slot')
  assert.equal(new Set(wins.map(a => a.id)).size, slots)
  assert.equal(allocations.length, slots)
  for (let i = 0; i < slots; i++) {
    const row = allocations[i]
    const interval = buffered ? bufferedSlot(i) : { offset: i * minutes, duration: minutes, bufferTimeAfter: 0 }
    const low = start + interval.offset * 60000
    assert.equal(Number(row.low), low)
    assert.equal(Number(row.high), low + (interval.duration + interval.bufferTimeAfter) * 60000)
    assert.equal(row.claim, wins.find(w => w.slot === i)?.id)
  }
}

export function prepareRequests(pool, scope, config, scenario, start, shortService, key, indices) {
  const { slots, minutes } = scenario
  const { locking, combineReads } = config
  return indices.map(i => {
    const slot = i % slots
    const interval = scenario.buffered ? bufferedSlot(slot) : undefined
    const service = interval ? shortService + '-' + interval.duration : minutes === 5 ? shortService : 'other'
    const plan = visits([{ ...stage, service,
      startTime: new Date(start + (interval?.offset ?? slot * minutes) * 60000).toISOString() }])
    const principal = 'customer-' + i
    let measured, checkout
    const proxy = { connect: () => measured.connect(), query: (...args) => measured.query(...args) }
    const storage = createPostgresStorage(proxy, { scope, locking, combineReads, combineWrites: true,
      onCheckout: sample => { checkout = sample } })
    const api = createReserve({ storage: () => storage, clock, settings: { slotStepMinutes: minutes ?? 5 } })
      .forRequest({ scope, principal, timezone: 'UTC' })
    const input = { key: key + '-' + i, plan }
    return async (replay = false) => {
      const { value, total, stages } = await measureAttempt('book', async wrapped => {
        measured = wrapped
        try {
          return await api.bookings.create(input)
        } catch (error) {
          if (error?.code !== 'slot_taken') throw error
          return null
        }
      }, pool, true)
      assert(checkout?.acquired && checkout.heldMs !== null)
      if (value) assert.equal(value.status, 'pending')
      assert.equal(value !== null, stages.commit !== undefined)
      assert.equal(value === null, stages.rollback !== undefined)
      const lock = stages.dayGate ?? stages.catalogLock
      if (replay) {
        assert(value)
        assert.equal(lock, undefined)
        assert.equal(stages.busyRead, undefined)
        assert.equal(stages.combinedWrite, undefined)
      } else assert(Number.isFinite(lock))
      return { slot, id: value?.id, total, checkout: stages.checkout, held: checkout.heldMs, lock,
        busyRead: stages.busyRead, commit: stages.commit, rollback: stages.rollback }
    }
  })
}

async function wave(pool, db, scope, config, scenario, start, shortService, application) {
  const requests = prepareRequests(pool, scope, config, scenario, start, shortService, randomUUID(),
    Array.from({ length: scenario.clients }, (_, i) => i))
  const waits = {}, maxLockAgeMs = {}
  let polling = true, samplingError
  const sampler = (async () => {
    while (polling) {
      await sampleWaits(db, application, waits, maxLockAgeMs)
      await new Promise(resolve => setTimeout(resolve, 25))
    }
  })().catch(error => { samplingError = error })
  const before = performance.now()
  const settled = await Promise.allSettled(requests.map(request => request()))
  const elapsed = performance.now() - before
  polling = false
  await sampler
  if (samplingError) throw samplingError
  const attempts = settled.map(result => {
    if (result.status === 'rejected') throw result.reason
    return result.value
  })
  await checkStored(db, scope, scenario, start, attempts)
  return { elapsed, waits, maxLockAgeMs, attempts }
}

export async function checkStored(db, scope, scenario, start, attempts) {
  const { rows } = await db.query(`SELECT claim, low, high FROM reserve_core.allocations
    WHERE scope=$1 AND resource='staff0' AND high>$2 AND low<$3 ORDER BY low`,
  [scope, start, start + 8 * 3600000])
  checkWave(scenario, start, attempts, rows)
}

const timeVariants = [32, 64].flatMap(limit =>
  ['resource', 'resource-day', 'resource-time'].map(locking => ({ limit, locking, combineReads: limit === 64 })))

// Across six passes every configuration appears in each position once and
// every ordered pair occurs as neighbours once (balanced Latin square).
export function timeOrder(pass) {
  return [0, 1, 5, 2, 4, 3].map(i => timeVariants[(i + pass - 1) % timeVariants.length])
}

export async function pilot(connectionString, db, scope, first, repeats, experiment, blocks = 1) {
  const extended = experiment === 'resource-time-32'
  const shapes = extended ? extendedScenarios : scenarios
  const pair = timeVariants.filter(v => v.limit === 32 && v.locking !== 'resource-day')
  const shortService = await installServices(db, scope, extended)
  let day = first
  for (let pass = 1; pass <= repeats; pass++) {
    const modes = extended ? pair : variants
    const configs = experiment === 'resource-time' ? timeOrder(pass) : pass % 2 ? modes : modes.toReversed()
    for (const config of configs) {
      const application = randomUUID()
      const pool = new Pool({ connectionString, application_name: application,
        max: config.limit, idleTimeoutMillis: 0, connectionTimeoutMillis: 30000 })
      try {
        await warmPool(pool, config.limit)
        let connects = 0
        pool.on('connect', () => connects++)
        const order = Array.from({ length: blocks }, (_, i) =>
          (pass + i) % 2 ? shapes : shapes.toReversed()).flat()
        for (const [index, scenario] of [scenarios[0], ...order].entries()) {
          const result = await wave(pool, db, scope, config, scenario, day, shortService, application)
          assert.equal(connects, 0, 'Connection churn invalidates warm pool timing')
          if (index) console.log(JSON.stringify({ pass,
            block: extended ? Math.ceil(index / shapes.length) : undefined, ...config, ...scenario, day: new Date(day).toISOString(),
            ...result }, (_, value) => typeof value === 'number' ? Math.round(value * 1000) / 1000 : value))
          day += 86400000
        }
      } finally {
        await pool.end()
      }
    }
  }
}

export async function installServices(db, scope, extended) {
  const shortService = 'short-' + randomUUID()
  const store = createPostgresStorage(db, { scope })
  const admin = createReserve({ storage: () => store, clock }).forAdmin({ scope, grants: { manageCatalog: true } })
  await admin.catalog.apply({ resources: [], services: [
    { id: shortService, durationType: 'fixed', duration: 5, requiredResources: [] },
    ...(extended ? cycle.map(({ duration, bufferTimeAfter }) => ({
      id: shortService + '-' + duration, durationType: 'fixed', duration, bufferTimeAfter, requiredResources: [],
    })) : []),
  ] })
  return shortService
}
