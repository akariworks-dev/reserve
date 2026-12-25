import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { createReserve } from '@akariworks/reserve'
import { createPostgresStorage, installPostgres } from '@akariworks/reserve-postgres'
import { ReservationError } from '@akariworks/reserve/storage'
import { reader } from '../postgres/queries.js'
import { catalog, clock, query, stage, visits } from './fixtures.ts'
import { parallel } from './planning-fixture.ts'

const connectionString = process.env.RESERVE_TEST_PG
assert(connectionString, 'Set RESERVE_TEST_PG to a fresh disposable local reserve_contract database')
const target = new URL(connectionString)
assert(['postgres:', 'postgresql:'].includes(target.protocol))
assert.equal(target.hostname, '127.0.0.1')
assert.equal(target.pathname, '/reserve_contract')
assert.equal(target.search, '')
const clients = 4
const pool = new Pool({ connectionString, max: clients })
const scope = randomUUID()
const midnight = Date.parse(query.range.from)
const day = 86_400_000

function report(name: string, samples: number[]) {
  samples.sort((a, b) => a - b)
  const q = (p: number) => +samples[Math.ceil(samples.length * p) - 1].toFixed(2)
  console.log(JSON.stringify({ name, clients, samples: samples.length,
    p50ms: q(.5), p95ms: q(.95), p99ms: q(.99) }))
}

async function fixture() {
  await installPostgres(pool)
  const storage = createPostgresStorage(pool, { scope })
  const reserve = createReserve({ storage: () => storage, clock })
  const seed = catalog(16)
  const sharedPool = seed.resources.find(resource => resource.id === 'pool')
  assert(sharedPool)
  sharedPool.quantity = 2
  await reserve.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(seed)
  // Synthetic history for the interval index, with 15 busy minutes every two hours.
  await pool.query(`WITH claims AS (
    INSERT INTO reserve_core.claims(scope,ref,revision,body)
    SELECT $1::text, g::text, 1, jsonb_build_object('actor','fixture','status','confirmed')
    FROM generate_series(0,99999) g RETURNING scope, ref
  ), slots AS (
    SELECT scope, ref, 'staff' || (ref::int % 16) AS staff,
      $2::bigint + (ref::int / 16 - 3125) * 7200000::bigint AS start_ms FROM claims
  )
  INSERT INTO reserve_core.allocations(scope,claim,resource,low,high,units)
  SELECT scope, ref, staff, start_ms, start_ms + 900000, 1 FROM slots`, [scope, midnight])
  await pool.query('ANALYZE reserve_core.allocations')
}

// Use the adapter's actual SQL and parameters, including exclusion and expiry.
async function explain(name: string, ids: string[], from: number, to: number) {
  const probe = reader(async (sql, ...args) => {
    const result = await pool.query<{ 'QUERY PLAN': [unknown] }>(
      'EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ' + sql, [scope, ...args],
    )
    const plan = result.rows[0]['QUERY PLAN'][0]
    console.log(JSON.stringify({ name, plan }))
    return { ...result, rows: [] }
  })
  await probe.busy(ids, from, to, clock())
}

const lockingModes = ['resource', 'resource-day'] as const
type Locking = typeof lockingModes[number]

function api(locking: Locking, principal: string) {
  const storage = createPostgresStorage(pool, { scope, locking })
  return createReserve({ storage: () => storage, clock }).forRequest({ scope, principal, timezone: 'UTC' })
}

async function reads() {
  const { availability } = api('resource', 'reader')
  const search = () => availability.search({ ...query, projection: 'summary' })
  const plan = () => availability.findPlans({ ...parallel, range: query.range, limit: 10 })
  const expected = await plan()
  assert.equal(expected.length, 10)
  assert.equal(expected[0].startTime, stage.startTime)
  const summary = [{ date: query.range.from, slotCount: 13, firstAvailableAt: stage.startTime }]
  const jobs = [{ name: 'summary', run: search, expected: summary, times: new Array<number>() },
    { name: 'findPlans', run: plan, expected, times: new Array<number>() }]
  for (let round = -5; round < 100; round++) {
    for (const job of jobs.reverse()) {
      const results = await Promise.all(Array.from({ length: clients }, async () => {
        const start = performance.now()
        const result = await job.run()
        if (round >= 0) job.times.push(performance.now() - start)
        return result
      }))
      for (const result of results) assert.deepEqual(result, job.expected)
    }
  }
  for (const job of jobs) report(job.name, job.times)
}

async function writes() {
  const jobs = lockingModes.flatMap(locking =>
    ['separate-days', 'same-slot'].map((mode, index) => ({
      name: locking + '/' + mode, race: mode === 'same-slot',
      resource: 'staff' + (index + (locking === 'resource' ? 0 : 2)),
      workers: Array.from({ length: clients }, (_, i) => api(locking, 'worker' + i)),
      accepted: new Array<number>(), denied: new Array<number>(),
    })))
  for (let round = -5; round < 100; round++) {
    for (const job of jobs.reverse()) {
      const results = await Promise.all(job.workers.map(async (worker, i) => {
        const date = (round + 5) * clients + (job.race ? 0 : i)
        const startTime = new Date(Date.UTC(2034, 0, date + 1, 10)).toISOString()
        const plan = visits([{ ...stage, service: 'other', resource: job.resource, startTime }])
        const begin = performance.now()
        try {
          const receipt = await worker.bookings.create({ key: job.name + round, plan })
          if (round >= 0) job.accepted.push(performance.now() - begin)
          assert.equal(receipt.status, 'pending')
          return true
        } catch (error) {
          if (!job.race || !(error instanceof ReservationError) || error.code !== 'slot_taken') throw error
          if (round >= 0) job.denied.push(performance.now() - begin)
          return false
        }
      }))
      assert.equal(results.filter(Boolean).length, job.race ? 1 : clients)
    }
  }
  for (const job of jobs) {
    report(job.name + '/accepted', job.accepted)
    if (job.race) report(job.name + '/slot_taken', job.denied)
  }
}

try {
  await fixture()
  for (const offset of [-250, 0, 250]) {
    const from = midnight + offset * day
    await explain('day/' + offset, ['staff0', 'staff1', 'pool'], from, from + day)
  }
  await explain('month', ['staff0', 'staff1', 'pool'], midnight, midnight + 30 * day)
  await reads()
  await writes()
} finally {
  await pool.end()
}
