import { localDatabase, warmPool } from './pg-benchmark.mjs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { createReserve } from '@akariworks/reserve'
import { createPostgresStorage, installPostgres } from '@akariworks/reserve-postgres'
import { catalog, clock, stage, visits } from './fixtures.ts'
import { mixedSlot, mixedSummary } from './write-mixed.mjs'
import { seedHistory } from './scale-history.mjs'
import { measureAttempt, postgresWindow, sampleWaits, summarize } from './waitlist-diagnostics.ts'

const connectionString = localDatabase()
const scope = process.env.RESERVE_PROFILE_SCOPE ?? randomUUID()
const observer = new Pool({ connectionString, max: 2 })
const first = Date.parse(stage.startTime)
const fixture = { scope, staff: 1000, claims: 1000000, first, days: 90 }

async function seed() {
  await installPostgres(observer)
  const store = createPostgresStorage(observer, { scope })
  const reserve = createReserve({ storage: () => store, clock })
  await reserve.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog(fixture.staff))
  await seedHistory(observer, fixture)
}

// Use identical logical workloads and reverse their order on alternating passes.
const day = 86400000
const samples = Number(process.env.RESERVE_WRITE_SAMPLES ?? 300)
const repeats = Number(process.env.RESERVE_WRITE_REPEATS ?? 2)
assert(Number.isSafeInteger(samples) && samples >= 100 && samples <= 5000)
assert(Number.isSafeInteger(repeats) && repeats > 0 && repeats <= 10)
const experiment = process.argv[2] ?? 'pool'
const locks = ['resource', 'resource-day'].map(locking => [32, 32, { pattern: 'shared', locking, combineReads: true }])
const readLimits = process.env.RESERVE_READ_POOL ? [Number(process.env.RESERVE_READ_POOL)] : [16, 32, 64]
assert(readLimits.every(n => [16, 32, 64].includes(n)), 'Choose RESERVE_READ_POOL 16, 32 or 64')
const experiments = {
  'same-day': [],
  'resource-time': [],
  'resource-time-32': [],
  'instances': [],
  pool: [[1, 32], [8, 32], [32, 32], [100, 32], [100, 8], [100, 16], [100, 64], ...locks],
  mixed: [32, 64].flatMap(limit => ['resource', 'resource-day'].flatMap(locking =>
    [false, true].map(combineReads => [100, limit, { pattern: 'mixed', locking, combineReads }]))),
  sustained: [[100, 16], [100, 32], [100, 64]],
  group: [0, 1000].map(commitDelayUs => [100, 16, { commitDelayUs }]),
  reads: readLimits.flatMap(limit => [false, true].map(combineReads => [100, limit, { combineReads }])),
  locks,
  combined: [false, true].map(combineWrites => [100, 32, { combineWrites, combineReads: false }]),
  prepared: [[100, 32], [100, 32, { prepared: true }]],
}
assert(Object.hasOwn(experiments, experiment), 'Choose pool, same-day, resource-time, resource-time-32, instances, mixed, sustained, group, reads, locks, combined or prepared')
const runs = experiments[experiment]
const blocks = experiment === 'resource-time-32' ? 4 : experiment === 'instances' ? 2 : 1
const round = value => Math.round(value * 1000) / 1000

// Use a dedicated test database. Read deltas without resetting server counters.
async function serverTotals() {
  if (process.env.RESERVE_PG_STATEMENTS !== '1') return
  const { rows: [row] } = await observer.query(`SELECT sum(calls)::int AS calls,
    sum(total_exec_time) AS ms, sum(total_plan_time) AS planning FROM pg_stat_statements
    WHERE dbid = (SELECT oid FROM pg_database WHERE datname=current_database())
      AND toplevel AND (query LIKE 'BEGIN%' OR query LIKE 'COMMIT%'
        OR query LIKE '%reserve_core%' OR query LIKE '%pg_advisory_xact_lock%')
      AND query NOT LIKE '%pg_stat_statements%'`)
  return row
}

// Flush each worker's local counters outside the measured interval. Holding
// all clients at once prevents the pool from handing us the same session twice.
function flushStats(pool, count) {
  return warmPool(pool, count, 'SELECT pg_stat_force_next_flush()')
}

async function run(offset, clients, limit, {
  pattern = 'spread', locking = 'resource', prepared = false, combineWrites = true,
  commitDelayUs, combineReads = false,
} = {}) {
  const name = randomUUID()
  const pool = new Pool({
    connectionString, application_name: name, max: limit, idleTimeoutMillis: 0,
    // Apply only to this batch's worker sessions. Both variants keep synchronous commits.
    ...(commitDelayUs === undefined ? {} : {
      options: `-c commit_delay=${commitDelayUs} -c commit_siblings=5 -c synchronous_commit=on`,
    }),
  })
  const waits = {}, maxLockAgeMs = {}
  let polling = false, sampler, samplingError
  try {
    await warmPool(pool, Math.min(clients, limit))
    if (commitDelayUs !== undefined) {
      const { rows: [settings] } = await pool.query(`
        SELECT current_setting('commit_delay')::int AS delay, current_setting('fsync') AS fsync,
          current_setting('synchronous_commit') AS sync, current_setting('commit_siblings')::int AS siblings`)
      assert.deepEqual(settings, { delay: commitDelayUs, fsync: 'on', sync: 'on', siblings: 5 })
    }
    let connects = 0
    pool.on('connect', () => connects++)
    // Each worker issues one command at a time and reuses its API across calls.
    const workers = Array.from({ length: clients }, (_, i) => {
      let active, checkout
      const proxy = { connect: () => active.connect(), query: (...args) => active.query(...args) }
      const store = createPostgresStorage(proxy, { scope, locking, prepared, combineWrites, combineReads,
        onCheckout: sample => { checkout = sample } })
      const api = createReserve({ storage: () => store, clock, settings: { slotStepMinutes: 60 } })
        .forRequest({ scope, principal: 'worker-' + i, timezone: 'UTC' })
      return async index => {
        const slot = pattern === 'mixed' ? mixedSlot(index, i)
          : { staff: pattern === 'shared' ? 0 : i, day: index, hour: 0 }
        const input = { key: name + '-' + index, plan: visits([{ ...stage, service: 'other',
          resource: 'staff' + slot.staff,
          startTime: new Date(first + (offset + slot.day) * day + slot.hour * 3600000).toISOString() }]) }
        checkout = undefined
        const { value, total, stages, timing } = await measureAttempt('book', measured => {
          active = measured
          return api.bookings.create(input)
        }, pool, true, true)
        assert.equal(value.status, 'pending')
        assert(stages.checkout >= 0 && stages.commit >= 0 && !stages.poolQuery)
        assert(checkout?.acquired && checkout.heldMs >= checkout.commitMs && checkout.commitMs !== null)
        // Client-visible interval after each lock response, through COMMIT.
        // Lock acquisition and release both happen inside server statements.
        const end = timing.spans.find(s => s.phase === 'commit')
        function afterLock(phase) {
          const lock = timing.spans.find(s => s.phase === phase)
          assert(lock && end && end.offsetMs >= lock.offsetMs + lock.durationMs)
          return (end.offsetMs + end.durationMs) - (lock.offsetMs + lock.durationMs)
        }
        return { shared: slot.staff === 0, total, ...stages, outside: timing.outsideMs, held: checkout.heldMs,
          afterCommandLock: afterLock('commandLock'),
          afterCatalogLock: afterLock(locking === 'resource-day' ? 'dayGate' : 'catalogLock') }
      }
    })
    async function batch(count, start) {
      let next = 0
      const rows = []
      await Promise.all(workers.map(async work => {
        while (next < count) rows.push(await work(start + next++))
      }))
      return rows
    }
    const warmup = Math.max(10, clients)
    await batch(warmup, 0)
    const measureWal = process.env.RESERVE_WRITE_WAL === '1'
    if (measureWal) await flushStats(pool, Math.min(clients, limit))
    const finishWal = measureWal ? await postgresWindow(observer) : undefined
    const before = await serverTotals()
    polling = true
    sampler = (async () => {
      while (polling) {
        await sampleWaits(observer, name, waits, maxLockAgeMs)
        await new Promise(resolve => setTimeout(resolve, 25))
      }
    })().catch(error => { samplingError = error })
    const start = performance.now()
    const measured = await batch(samples, warmup)
    const elapsed = performance.now() - start
    polling = false
    await sampler
    if (samplingError) throw samplingError
    const after = await serverTotals()
    assert.equal(connects, 0, 'Connection churn invalidates warm pool timing')
    if (finishWal) await flushStats(pool, Math.min(clients, limit))
    const wal = await finishWal?.()
    const groups = pattern === 'mixed' ? mixedSummary(measured, summarize) : undefined
    const rows = measured.map(({ shared, ...sample }) => sample)
    const mean = {}
    for (const key of Object.keys(rows[0])) {
      assert(rows.every(row => Number.isFinite(row[key])))
      mean[key] = round(rows.reduce((sum, row) => sum + row[key], 0) / rows.length)
    }
    const stats = summarize(rows, true)
    const server = after && { callsPerOp: (after.calls - before.calls) / samples,
      executionMsPerOp: round((after.ms - before.ms) / samples),
      planningMsPerOp: after.planning > before.planning ? round((after.planning - before.planning) / samples) : null }
    if (server) assert.equal(server.callsPerOp, 9 - Number(combineWrites) - Number(combineReads), 'Unexpected statements per creation')
    return { clients, limit, pattern, locking, prepared, combineWrites, combineReads, commitDelayUs, warmup, ops: round(samples * 1000 / elapsed),
      ...stats, p95: stats.p95.total, atP95: stats.p95, mean,
      checkoutPercent: round(100 * mean.checkout / mean.total), waits, maxLockAgeMs, server, wal, groups }
  } finally {
    polling = false
    await pool.end()
    await sampler
  }
}

try {
  if (!process.env.RESERVE_PROFILE_SCOPE) await seed()
  const postgres = (await observer.query('SHOW server_version')).rows[0].server_version
  console.log(JSON.stringify({ fixture, experiment, samples: runs.length ? samples : undefined, repeats, blocks: blocks > 1 ? blocks : undefined, readLimits: experiment === 'reads' ? readLimits : undefined, node: process.version, postgres }))
  const { rows: [last] } = await observer.query(
    'SELECT max(high) AS high FROM reserve_core.allocations WHERE scope=$1', [scope])
  assert(last.high, 'Missing write fixture')
  let offset = Math.ceil((Number(last.high) - first) / day) + 1
  if (experiment === 'instances') {
    const { compareInstances } = await import('./write-instances.mjs')
    await compareInstances(observer, scope, first + offset * day, repeats, blocks)
  } else if (!runs.length) {
    const { pilot } = await import('./same-day.mjs')
    await pilot(connectionString, observer, scope, first + offset * day, repeats, experiment, blocks)
  }
  for (let pass = 1; pass <= repeats; pass++) {
    for (const args of pass % 2 ? runs : runs.toReversed()) {
      const result = await run(offset, ...args)
      console.log(JSON.stringify({ pass, ...result }, (_, v) => typeof v === 'number' ? round(v) : v))
      offset += samples + result.warmup
    }
  }
} finally {
  await observer.end()
}
