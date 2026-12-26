import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { Pool } from 'pg'
import { createReserve } from '@akariworks/reserve'
import { createAdmin } from '@akariworks/reserve/admin'
import { createPostgresStorage, installPostgres } from '@akariworks/reserve-postgres'
import { createWaitlist, installWaitlist } from '@akariworks/reserve-waitlist'
import { catalog, clock, stage, visits } from './fixtures.ts'
import { localDatabase } from './pg-benchmark.mjs'

const { values, positionals } = parseArgs({
  allowPositionals: true, options: { early: { type: 'boolean' }, baseline: { type: 'string' } },
})
const versions = [{ label: positionals[0] ?? 'current', create: createWaitlist }]
if (values.baseline) {
  const previous = await import(pathToFileURL(resolve(values.baseline, 'index.js')))
  assert.notEqual(previous.createWaitlist, createWaitlist, 'Use a separate trusted build of Waitlist')
  versions.push({ label: 'baseline', create: previous.createWaitlist })
}
const scenarios = ['same-day', 'booked-days']
if (values.early) scenarios.push('early')
const iso = minutes => new Date(Date.parse(stage.startTime) + minutes * 60000).toISOString()
const pool = new Pool({ connectionString: localDatabase(), max: 1, idleTimeoutMillis: 0 })
let queries = 0
pool.on('connect', client => {
  const run = client.query
  client.query = function (...args) {
    queries++
    return run.apply(this, args)
  }
})

async function setup(scenario, ranges, { label, create }) {
  const scope = randomUUID()
  const storage = createPostgresStorage(pool, { scope })
  const fixture = catalog(1)
  for (const slot of fixture.resources[0].schedules[0].recurringSlots) slot.endTime = '10:00'
  await createAdmin(storage).catalog.apply(fixture)
  const reserve = { clock, settings: { slotStepMinutes: 60 } }
  const { bookings } = createReserve({ storage: () => storage, ...reserve }).forRequest({ scope, principal: 'blocker' })
  const worker = create({ pool, scope, reserve, context: () => ({ timezone: 'UTC' }) })
  const owner = worker.forOwner('customer')
  const sameDay = scenario === 'same-day'
  const early = scenario === 'early'

  // Keep the number of bookings fixed when varying the number of windows.
  const occupied = []
  for (let day = 0; day < (sameDay ? 1 : 16); day++) {
    const plan = visits([{ ...stage, service: 'other', startTime: iso(-1440 * day) }])
    occupied.push(await bookings.create({ key: 'book-' + day, plan }))
  }
  const free = async day => {
    const { id, revision } = occupied[day]
    await bookings.cancel({ id, revision, key: 'free' })
  }
  if (early) await free(ranges - 1)

  // Input starts with the latest window. The queue searches in chronological order.
  const width = sameDay ? 1 : 60
  const additionalRanges = Array.from({ length: ranges - 1 }, (_, i) => {
    const offset = -(i + 1) * (sameDay ? 3 : 1440)
    return { from: iso(offset), to: iso(offset + width) }
  })
  const window = { serviceId: 'other', resourceIds: [stage.resource], from: iso(0), to: iso(width),
    ...(additionalRanges.length ? { additionalRanges } : {}) }
  let entry = await owner.join({ key: 'join', window })
  const samples = []
  async function poll(expectOffer) {
    queries = 0
    const start = performance.now()
    const page = await worker.poll({ limit: 1, diagnostics: true })
    const sample = { ms: +(performance.now() - start).toFixed(3), queries }
    assert.deepEqual(page.errors, [])
    assert.deepEqual(page.expired, [])
    assert.deepEqual(page.diagnostics.map(d => d.outcome), [expectOffer ? 'offered' : 'no_start'])
    assert.deepEqual(page.offers.map(o => o.entryId), expectOffer ? [entry.entryId] : [])
    if (expectOffer) {
      entry = page.offers[0]
      assert.equal(entry.plan.steps[0].startTime, early ? iso(-1440 * (ranges - 1)) : stage.startTime)
    }
    return sample
  }

  return {
    async sample(round) {
      if (early && round > 0) {
        const { entryId, revision } = entry
        await owner.decline({ entryId, revision, key: 'decline-' + round })
        entry = await owner.join({ window, key: 'join-' + round })
      }
      const result = await poll(early)
      if (round >= 6) samples.push(result)
    },
    async report() {
      if (!early) {
        await free(0)
        await poll(true)
      }
      const again = await worker.poll()
      assert.deepEqual(again.errors, [])
      assert.deepEqual(again.offers, [])
      const sorted = samples.map(s => s.ms).sort((a, b) => a - b)
      const percentile = p => sorted[Math.ceil(p * sorted.length) - 1]
      return { label, scenario, scope, ranges, queries: [...new Set(samples.map(s => s.queries))],
        p50: percentile(.5), p95: percentile(.95), max: sorted.at(-1), samples }
    },
  }
}

try {
  await installPostgres(pool)
  await installWaitlist(pool)
  for (const scenario of scenarios) {
    const cases = []
    for (const ranges of [1, 4, 16]) {
      const pair = []
      for (const version of versions) pair.push(await setup(scenario, ranges, version))
      cases.push(pair)
    }
    for (let round = 0; round < 66; round++) {
      for (let i = 0; i < cases.length; i++) {
        const pair = cases[(round + i) % cases.length]
        for (const test of round % 2 ? pair.toReversed() : pair) await test.sample(round)
      }
    }
    for (const test of cases.flat()) console.log(JSON.stringify(await test.report()))
  }
} finally {
  await pool.end()
}
