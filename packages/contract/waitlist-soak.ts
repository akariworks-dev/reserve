// Closed-loop contention. Each process owns an equal share of 16 connections.
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { createAdmin } from '@akariworks/reserve/admin'
import { createPostgresStorage, installPostgres } from '@akariworks/reserve-postgres'
import { installWaitlist, type Waiting, type Offer, type Accepted } from '@akariworks/reserve-waitlist'
import { catalog, clock, stage, visits } from './fixtures.ts'
import { type AttemptDetail, type CommitSummary, commitTimes, postgresWindow, sampleWaits, summarize } from './waitlist-diagnostics.ts'
import { workers, type Command } from './waitlist-workers.ts'

const url = new URL(process.env.RESERVE_TEST_PG ?? 'about:blank')
assert(['postgres:', 'postgresql:'].includes(url.protocol) && url.hostname === '127.0.0.1' &&
  url.pathname === '/reserve_contract' && !url.search, 'Use an isolated local reserve_contract database')
const count = Number(process.env.RESERVE_PROCESSES ?? 2)
const windows = Number(process.env.RESERVE_WINDOWS ?? 2)
const seconds = Number(process.env.RESERVE_WINDOW_SECONDS ?? 30)
const intervalMs = Number(process.env.RESERVE_RACE_INTERVAL_MS ?? 0)
assert(Number.isSafeInteger(intervalMs) && intervalMs >= 0 && intervalMs <= 60000)
const wal = process.argv.includes('--wal')
const traceCommits = process.argv.includes('--commit-timing')
const diagnostic = traceCommits || wal || process.argv.includes('--diagnostic')
assert([1, 2, 4, 8, 16].includes(count))
for (const n of [windows, seconds]) assert(Number.isSafeInteger(n) && n > 0)
const pool = new Pool({ connectionString: url.href, max: 1 })
const clients = 16
const split = process.env.RESERVE_QUEUES !== undefined
const queues = Number(process.env.RESERVE_QUEUES ?? 1)
const pollQueues = process.argv.includes('--poll')
assert([1, 2, 4, 8, 16].includes(queues))
assert(!pollQueues || queues === 1, 'Poll scans all queues, use one queue for competing scans')
assert(!traceCommits || !pollQueues, 'Commit timing requires direct matching')
const application = 'reserve-soak-' + process.pid
const width = clients / queues
const choices = Array.from({ length: queues }, (_, i) =>
  ({ plan: visits([{ ...stage, resource: 'staff' + i }]) }))
// Each group has a dedicated worker. Remove the shared room for disjoint trials.
const seed = split ? catalog(clients) : catalog()
if (split) seed.services[0].requiredResources = []

type Samples = Map<string, Parameters<typeof summarize>[0]>
type Results = { join: Waiting; match: Offer | null; accept: Accepted | null; replay: Accepted }

type Slow = { label: string; timing: AttemptDetail }[]
async function race(group: ReturnType<typeof workers>, samples: Samples, slow: Slow, commits?: CommitSummary) {
  const scope = randomUUID()
  await createAdmin(createPostgresStorage(pool, { scope })).catalog.apply(seed)
  async function run<C extends Command>(command: C): Promise<Results[C['operation']][]> {
    const { operation } = command
    const attempts = await group.race({ scope, clients, width, pollQueues, ...command })
    assert.equal(attempts.length, clients)
    if (commits) await commitTimes(pool, application, operation, attempts, commits)
    for (const { outcome, total, stages, timing } of attempts) {
      const label = operation + '.' + outcome
      if (timing && total > 500) slow.push({ label, timing })
      if (diagnostic) assert((stages.checkout ?? -1) >= 0 && (stages.begin ?? -1) >= 0 &&
        ((stages.commit ?? -1) >= 0 || (stages.rollback ?? -1) >= 0))
      if (!samples.has(label)) samples.set(label, [])
      samples.get(label)!.push({ total, ...stages })
    }
    return attempts.map(sample => sample.value as Results[C['operation']])
  }
  const entries = await run({ operation: 'join', choices })
  const matched = await run({ operation: 'match', choices })
  const offers = choices.map((_, i) => {
    const groupOffers = matched.slice(i * width, (i + 1) * width).filter(offer => offer !== null)
    assert.equal(groupOffers.length, 1)
    assert.equal(groupOffers[0].entryId, entries[(i + 1) * width - 1].entryId)
    return groupOffers[0]
  })
  const results = await run({ operation: 'accept', offers })
  const winners = choices.map((_, i) => {
    const accepted = results.slice(i * width, (i + 1) * width)
    assert.equal(accepted.filter(Boolean).length, 1)
    const winner = i * width + accepted.findIndex(Boolean)
    assert.equal(results[winner]!.booking.expiresAt, clock() + 120000)
    return winner
  })
  const replays = await run({ operation: 'replay', offers, winners })
  replays.forEach((value, i) => assert.deepEqual(value, results[winners[Math.floor(i / width)]]))
  const { rows: [row] } = await pool.query(`
    SELECT (SELECT count(*)::int FROM reserve_core.claims WHERE scope=$1) AS claims,
      count(*)::int AS events, count(*) FILTER (WHERE status='accepted')::int AS accepted
    FROM reserve_waitlist.outbox WHERE scope=$1`, [scope])
  assert.deepEqual(row, { claims: queues, events: clients + 2 * queues, accepted: queues })
}

const group = workers(count, diagnostic, traceCommits)
try {
  await installPostgres(pool)
  await installWaitlist(pool)
  await race(group, new Map(), [])
  await group.stats()
  for (let window = 1; window <= windows; window++) {
    const finish = wal && await postgresWindow(pool)
    const startedAt = Date.now()
    const start = performance.now()
    const samples: Samples = new Map()
    const slow: Slow = []
    const commits = traceCommits ? { n: 0, missing: 0 } : undefined
    const waits = {}
    // One observer connection outside the worker budget. No query text or parameters.
    const maxLockAgeMs = {}
    let pending: Promise<void> | undefined, pollError: unknown
    const poll = diagnostic ? setInterval(() => {
      if (pending || pollError) return
      pending = sampleWaits(pool, application, waits, maxLockAgeMs)
        .catch(error => { pollError = error })
        .finally(() => { pending = undefined })
    }, 25) : undefined
    let races = 0
    try {
      do {
        const begin = performance.now()
        await race(group, samples, slow, commits)
        if (pollError) throw pollError
        races++
        const delay = Math.min(begin + intervalMs, start + seconds * 1000) - performance.now()
        if (delay > 0) await sleep(delay)
      } while (performance.now() - start < seconds * 1000)
    } finally {
      clearInterval(poll)
      await pending
    }
    if (pollError) throw pollError
    const elapsedMs = performance.now() - start
    const postgres = finish ? { ...await finish(), tableBytes: {} } : undefined
    if (postgres) {
      const { rows } = await pool.query(`
        SELECT schemaname || '.' || relname AS name, pg_total_relation_size(relid) AS bytes
        FROM pg_stat_user_tables WHERE schemaname IN ('reserve_core', 'reserve_waitlist')`)
      postgres.tableBytes = Object.fromEntries(rows.map(row => [row.name, Number(row.bytes)]))
    }
    const stats = await group.stats()
    const latency = Object.fromEntries([...samples].map(([label, rows]) =>
      [label, summarize(rows, diagnostic)]))
    console.log(JSON.stringify({ window, processes: count, diagnostic, queues, split, pollQueues, ...(intervalMs && { intervalMs }), races, stats, waits,
      ...(diagnostic && { startedAt, maxLockAgeMs, slow }), elapsedMs, postgres, commits, latency }))
  }
} finally {
  await group.close()
  await pool.end()
}
