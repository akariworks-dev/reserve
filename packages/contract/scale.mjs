import { localDatabase } from './pg-benchmark.mjs'
import { seedHistory } from './scale-history.mjs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { availableParallelism, cpus } from 'node:os'
import { Client, Pool } from 'pg'
import { createReserve } from '@akariworks/reserve'
import { createPostgresStorage, installPostgres } from '@akariworks/reserve-postgres'
import { verifyScale } from './scale-budget.mjs'
import { catalog, clock, query, stage, visits } from './fixtures.ts'

const profiles = {
  small: { staff: 10, claims: 1000, clients: 1, days: 1, steps: 1 },
  medium: { staff: 100, claims: 100000, clients: 25, days: 30, steps: 3 },
  large: { staff: 1000, claims: 1000000, clients: 100, days: 90, steps: 8 },
}
const profile = process.argv[2] ?? 'small'
assert(Object.hasOwn(profiles, profile), 'Choose small, medium or large')
const { staff, claims, clients, days, steps } = profiles[profile]
const connectionString = localDatabase()
const scope = randomUUID()
const day = 86400000
const first = Date.parse(stage.startTime)
const iso = ms => new Date(ms).toISOString()
const range = { from: query.range.from, to: iso(first + days * day).slice(0, 10) }
const connections = Math.min(32, clients)
const warmup = Math.max(10, clients)
const samples = Math.max(100, 2 * clients)
const combineReads = process.env.RESERVE_COMBINE_READS === '1'
const report = {
  combineReads,
  measuredAt: new Date().toISOString(),
  profile, ...profiles[profile], connections, warmup, samples, node: process.version,
  revision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  cpu: cpus()[0]?.model, parallelism: availableParallelism(), results: {},
}
let metrics
// Time whole lock-bearing statements, including SQL execution and transport.
class MeasuredClient extends Client {
  query(sql, ...args) {
    if (!metrics) return super.query(sql, ...args)
    const current = metrics
    current.sql++
    const start = performance.now()
    const result = super.query(sql, ...args)
    if (result?.then && /pg_advisory_xact_lock|FOR (UPDATE|SHARE)/i.test(sql))
      return result.finally(() => { current.lockStatementMs += performance.now() - start })
    return result
  }
}
const pool = new Pool({ connectionString, max: connections, Client: MeasuredClient })
const round = value => +value.toFixed(3)

async function measure(name, operation) {
  async function batch(count, offset) {
    const times = []
    let next = 0
    await Promise.all(workers.map(async (api, worker) => {
      while (next < count) {
        const index = offset + next++
        const start = performance.now()
        await operation(api, worker, index)
        times.push(performance.now() - start)
      }
    }))
    return times.sort((a, b) => a - b)
  }
  await batch(warmup, 0)
  metrics = { sql: 0, lockStatementMs: 0, evaluations: 0 }
  const start = performance.now()
  const times = await batch(samples, warmup)
  const elapsed = performance.now() - start
  assert.equal(times.length, samples)
  assert(metrics.sql > 0)
  const percentile = p => round(times[Math.ceil(samples * p) - 1])
  report.results[name] = {
    p50: percentile(.5), p95: percentile(.95), p99: percentile(.99),
    operationsPerSecond: round(samples * 1000 / elapsed), sqlPerOp: metrics.sql / samples,
    lockStatementMsPerOp: round(metrics.lockStatementMs / samples),
    evaluationsPerOp: metrics.evaluations / samples, rssMiB: round(process.memoryUsage().rss / 2 ** 20),
  }
  metrics = undefined
}

const store = createPostgresStorage(pool, { scope, combineReads })
const reserve = createReserve({ storage: () => store, clock, settings: { slotStepMinutes: 60 },
  observe(event) { if (metrics && event.query) metrics.evaluations += event.query.evaluations ?? 0 },
})
const workers = Array.from({ length: clients }, (_, i) =>
  reserve.forRequest({ scope, principal: 'worker-' + i, timezone: 'UTC' }))
try {
  report.postgres = (await pool.query('SHOW server_version')).rows[0].server_version
  await installPostgres(pool)
  await reserve.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog(staff))
  await seedHistory(pool, { scope, claims, staff, first, days })
  const resources = i => ({ allOf: ['staff' + i] })
  await measure('search', async (api, i) => {
    const rows = await api.availability.search({ range, serviceId: 'other', resources: resources(i), projection: 'summary' })
    assert.equal(rows.length, days)
    assert(rows.every((row, d) => row.slotCount === 8 - d % 2))
  })
  await measure('plan', async (api, i) => {
    const offers = await api.availability.findPlans({ range, limit: 1,
      steps: Array.from({ length: steps }, (_, j) => ({ id: 's' + j, serviceId: 'other',
        resources: resources(i), ...(j ? { maxGapMinutes: 0 } : {}) })) })
    assert.equal(offers.length, 1)
    assert.deepEqual(offers[0].plan.steps.map(s => s.startTime),
      Array.from({ length: steps }, (_, j) => iso(first + j * 3600000)))
  })
  await measure('book', async (api, i, index) => {
    const plan = visits([{ ...stage, service: 'other', resource: 'staff' + i,
      startTime: iso(first + (days + 3 + index) * day) }])
    const receipt = await api.bookings.create({ key: 'book-' + index, plan })
    assert.equal(receipt.status, 'pending')
  })
  const race = await Promise.allSettled(workers.map(api =>
    api.bookings.create({ key: 'contended', plan: visits([stage]) })))
  assert.equal(race.filter(r => r.status === 'fulfilled').length, 1)
  assert.equal(race.filter(r => r.reason?.code === 'slot_taken').length, clients - 1)
  report.contention = { accepted: 1, rejected: clients - 1 }
  const output = JSON.stringify(report, null, 2) + '\n'
  console.log(output)
  if (process.env.RESERVE_REPORT) writeFileSync(process.env.RESERVE_REPORT, output, { flag: 'wx' })
  verifyScale(report, {
    limitsJSON: process.env.RESERVE_P95_LIMITS,
    toleranceFraction: process.env.RESERVE_P95_TOLERANCE,
    baseline: process.env.RESERVE_BASELINE && JSON.parse(readFileSync(process.env.RESERVE_BASELINE, 'utf8')),
  })
} finally {
  await pool.end()
}
