// Closed-loop contention. Each process owns an equal share of 16 connections.
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { createAdmin } from '@akariworks/reserve/admin'
import { createPostgresStorage, installPostgres } from '@akariworks/reserve-postgres'
import { installWaitlist } from '@akariworks/reserve-waitlist'
import { catalog, clock, stage, visits } from './fixtures.js'
import { postgresWindow } from './waitlist-diagnostics.js'
import { workers } from './waitlist-workers.js'

const url = new URL(process.env.RESERVE_TEST_PG ?? 'about:blank')
assert(['postgres:', 'postgresql:'].includes(url.protocol) && url.hostname === '127.0.0.1' &&
  url.pathname === '/reserve_contract' && !url.search, 'Use an isolated local reserve_contract database')
const count = Number(process.env.RESERVE_PROCESSES ?? 2)
const windows = Number(process.env.RESERVE_WINDOWS ?? 2)
const seconds = Number(process.env.RESERVE_WINDOW_SECONDS ?? 30)
const intervalMs = Number(process.env.RESERVE_RACE_INTERVAL_MS ?? 0)
assert(Number.isSafeInteger(intervalMs) && intervalMs >= 0 && intervalMs <= 60000)
const wal = process.argv.includes('--wal')
const diagnostic = wal || process.argv.includes('--diagnostic')
assert([1, 2, 4, 8, 16].includes(count))
for (const n of [windows, seconds]) assert(Number.isSafeInteger(n) && n > 0)
const pool = new Pool({ connectionString: url.href, max: 1 })
const clients = 16
const split = process.env.RESERVE_QUEUES !== undefined
const queues = Number(process.env.RESERVE_QUEUES ?? 1)
const pollQueues = process.argv.includes('--poll')
assert([1, 2, 4, 8, 16].includes(queues))
assert(!pollQueues || queues === 1, 'Poll scans all queues, use one queue for competing scans')
const width = clients / queues
const choices = Array.from({ length: queues }, (_, i) =>
  ({ plan: visits([{ ...stage, resource: 'staff' + i }]) }))
// Each group has a dedicated worker. Remove the shared room for disjoint trials.
const seed = split ? catalog(clients) : catalog()
if (split) seed.services[0].requiredResources = []

async function race(group, samples) {
  const scope = randomUUID()
  await createAdmin(createPostgresStorage(pool, { scope })).catalog.apply(seed)
  async function run(operation, args) {
    const attempts = await group.race({ scope, clients, width, operation, pollQueues, ...args })
    assert.equal(attempts.length, clients)
    for (const { outcome, total, stages } of attempts) {
      const label = operation + '.' + outcome
      if (diagnostic) assert(stages.checkout >= 0 && stages.begin >= 0 &&
        (stages.commit >= 0 || stages.rollback >= 0))
      if (!samples.has(label)) samples.set(label, [])
      samples.get(label).push({ total, ...stages })
    }
    return attempts.map(sample => sample.value)
  }
  const entries = await run('join', { choices })
  const matched = await run('match', { choices })
  const offers = choices.map((_, i) => {
    const groupOffers = matched.slice(i * width, (i + 1) * width).filter(Boolean)
    assert.equal(groupOffers.length, 1)
    assert.equal(groupOffers[0].entryId, entries[(i + 1) * width - 1].entryId)
    return groupOffers[0]
  })
  const results = await run('accept', { offers })
  const winners = choices.map((_, i) => {
    const accepted = results.slice(i * width, (i + 1) * width)
    assert.equal(accepted.filter(Boolean).length, 1)
    const winner = i * width + accepted.findIndex(Boolean)
    assert.equal(results[winner].booking.expiresAt, clock() + 120000)
    return winner
  })
  const replays = await run('replay', { offers, winners })
  replays.forEach((value, i) => assert.deepEqual(value, results[winners[Math.floor(i / width)]]))
  const { rows: [row] } = await pool.query(`
    SELECT (SELECT count(*)::int FROM reserve_core.claims WHERE scope=$1) AS claims,
      count(*)::int AS events, count(*) FILTER (WHERE status='accepted')::int AS accepted
    FROM reserve_waitlist.outbox WHERE scope=$1`, [scope])
  assert.deepEqual(row, { claims: queues, events: clients + 2 * queues, accepted: queues })
}

const group = workers(count, diagnostic)
try {
  await installPostgres(pool)
  await installWaitlist(pool)
  await race(group, new Map())
  await group.race({ operation: 'stats' })
  for (let window = 1; window <= windows; window++) {
    const finish = wal && await postgresWindow(pool)
    const start = performance.now()
    const samples = new Map()
    const waits = {}
    // One observer connection outside the worker budget. No query text or parameters.
    let pending
    const poll = diagnostic && setInterval(() => {
      if (pending) return
      pending = pool.query(`SELECT wait_event_type, wait_event FROM pg_stat_activity
        WHERE application_name = $1 AND state = 'active'`, ['reserve-soak-' + process.pid])
        .then(({ rows }) => {
          for (const row of rows) {
            const key = row.wait_event_type ? row.wait_event_type + '.' + row.wait_event : 'active'
            waits[key] = (waits[key] ?? 0) + 1
          }
        }).finally(() => { pending = undefined })
    }, 25)
    let races = 0
    try {
      do {
        const begin = performance.now()
        await race(group, samples)
        races++
        const delay = Math.min(begin + intervalMs, start + seconds * 1000) - performance.now()
        if (delay > 0) await sleep(delay)
      } while (performance.now() - start < seconds * 1000)
    } finally {
      clearInterval(poll)
      await pending
    }
    const elapsedMs = performance.now() - start
    const postgres = finish ? await finish() : undefined
    if (wal) {
      const { rows } = await pool.query(`
        SELECT schemaname || '.' || relname AS name, pg_total_relation_size(relid) AS bytes
        FROM pg_stat_user_tables WHERE schemaname IN ('reserve_core', 'reserve_waitlist')`)
      postgres.tableBytes = Object.fromEntries(rows.map(row => [row.name, Number(row.bytes)]))
    }
    const stats = await group.race({ operation: 'stats' })
    const latency = {}
    for (const [label, rows] of samples) {
      rows.sort((a, b) => a.total - b.total)
      const at = p => rows[Math.ceil(p * rows.length) - 1]
      // The stage values belong to the same attempt as the p95 total.
      latency[label] = { n: rows.length, p50: at(.5).total, p95: at(.95), p99: at(.99).total,
        ...(diagnostic && { atP99: at(.99), slowest: rows.at(-1) }) }
    }
    console.log(JSON.stringify({ window, processes: count, diagnostic, queues, split, pollQueues, ...(intervalMs && { intervalMs }), races, stats, waits,
      elapsedMs, postgres, latency }))
  }
} finally {
  await group.close()
  await pool.end()
}
