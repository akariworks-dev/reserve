// Alternate variants on one connection. Measure complete commands, including commit.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { createReserve } from '@akariworks/reserve'
import { type Engine, type Receipt } from '@akariworks/reserve-contracts'
import { type EventConsumer } from '@akariworks/reserve/extensions'
import { installPostgres, createPostgresStorage, withPostgresTransaction } from '@akariworks/reserve-postgres'
import { catalog, clock, stage, visits } from './fixtures.js'

const connectionString = process.env.RESERVE_TEST_PG
assert(connectionString, 'Set RESERVE_TEST_PG to an isolated local reserve_contract database')
const target = new URL(connectionString)
assert(['postgres:', 'postgresql:'].includes(target.protocol))
assert.equal(target.hostname, '127.0.0.1')
assert.equal(target.pathname, '/reserve_contract')
assert.equal(target.search, '')
const shared = process.argv.includes('--shared')
const split = process.argv.includes('--split')
assert(!(shared && split), 'Choose one worker layout')
const backlog = shared || split || process.argv.includes('--backlog')
const wal = backlog || process.argv.includes('--wal')
const args = process.argv.slice(2)
const repeat = args.filter(arg => arg.startsWith('--cycles='))
assert(repeat.length <= 1 && (!repeat.length || backlog), 'Use --cycles=N once with a backlog mode')
const cycles = repeat.length ? Number(repeat[0].slice('--cycles='.length)) : backlog ? 2 : 1
assert(Number.isSafeInteger(cycles) && cycles > 0, 'Expected a positive cycle count')
const baseline = args.find(arg => arg !== repeat[0] && !['--wal', '--backlog', '--shared', '--split'].includes(arg))
assert(!backlog || !baseline, 'Backlog measurements require one adapter on a fresh database')
const variants: [string, typeof createPostgresStorage][] = [['current', createPostgresStorage]]
if (baseline) variants.unshift(['baseline', (await import(baseline)).createPostgresStorage])
let calls = 0
function connection() {
  const pool = new Pool({ connectionString, max: 1 })
  pool.on('connect', client => {
    client.query = new Proxy(client.query, {
      apply(query, receiver, args) {
        calls++
        return Reflect.apply(query, receiver, args)
      },
    })
  })
  return pool
}
const pools = Array.from({ length: shared || split ? 4 : 1 }, connection)
const pool = pools[0]

// Cluster-wide insert positions include concurrent and background writes.
// Use an otherwise idle instance. Probes are outside the timed client calls.
async function position() {
  const { rows } = await pool.query("SELECT pg_wal_lsn_diff(pg_current_wal_insert_lsn(), '0/0') AS bytes")
  return BigInt(rows[0].bytes)
}

type Sample = { ms: number; calls: number; bytes: number }
type Job = {
  name: string
  scope: string
  targets: string[]
  storage: typeof createPostgresStorage
  bookings: Engine['bookings']
  replay?: () => Promise<void>
  times: Record<'create' | 'cancel', Sample[]>
}
const rounds = backlog ? 312 : 60
const warmups = 8
const commandsPerScope = 2 * (rounds + warmups)
const fanout = 16
const deliveriesPerScope = commandsPerScope * fanout
try {
  await installPostgres(pool)
  console.log(process.version, (await pool.query('SHOW server_version')).rows[0].server_version)
  if (backlog) await snapshot('empty', 0, 0, 0)
  for (let cycle = 1; cycle <= cycles; cycle++) await workload(cycle)
} finally {
  await Promise.all(pools.map(db => db.end()))
}

async function workload(cycle: number) {
  const jobs: Job[] = []
  const retained = commandsPerScope * cycle
  if (backlog) console.log('cycle', cycle)
  for (const count of backlog ? [fanout] : [0, 1, 4, fanout]) {
    const targets = Array.from({ length: count }, (_, i) => 'target-' + i)
    for (const [name, storage] of variants) {
      const scope = randomUUID()
      const reserve = createReserve({ storage: scope => storage(pool, { scope }), clock,
        outbox: count ? targets : undefined })
      await reserve.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog())
      const { bookings } = reserve.forRequest({ scope, principal: 'customer' })
      jobs.push({ name, scope, targets, storage, bookings, times: { create: [], cancel: [] } })
    }
  }
  for (let i = 0; i < rounds + warmups; i++) {
    for (const job of jobs) {
      const { bookings, times } = job
      async function measure(action: 'create' | 'cancel', run: () => Promise<Receipt>) {
        const lsn = wal && i >= warmups ? await position() : undefined
        const before = calls
        const start = performance.now()
        const result = await run()
        if (i >= warmups) times[action].push({
          ms: performance.now() - start, calls: calls - before,
          bytes: lsn === undefined ? 0 : Number(await position() - lsn),
        })
        return result
      }
      const input = { key: 'create-' + i, plan: visits([stage]) }
      const created = await measure('create', () => bookings.create(input))
      const cancel = { id: created.id, revision: 1, key: 'cancel-' + i }
      const cancelled = await measure('cancel', () => bookings.cancel(cancel))
      if (i === 0) job.replay = async () => {
        assert.deepEqual(await bookings.create(input), created)
        assert.deepEqual(await bookings.cancel(cancel), cancelled)
      }
      assert.equal(cancelled.status, 'cancelled')
      assert.deepEqual(await bookings.create(input), created)
    }
    jobs.push(jobs.shift()!)
  }
  console.log('variant,consumers,action,calls,p50_ms,p95_ms' + (wal ? ',wal_bytes_per_command' : ''))
  for (const { name, scope, targets, times } of jobs.sort((a,b) => a.targets.length-b.targets.length || a.name.localeCompare(b.name))) {
    const count = targets.length
    const { rows: [row] } = await pool.query(`
      SELECT count(*)::int AS jobs,
        count(*) FILTER (WHERE body->'job'->>'revision'='1' AND body->'job'->>'dueAt'=$2)::int AS due,
        count(*) FILTER (WHERE body->'job'->>'revision'='2' AND body->'job'->>'dueAt' IS NULL)::int AS blocked,
        (SELECT count(*)::int FROM reserve_core.events WHERE scope=$1) AS events
      FROM reserve_core.deliveries WHERE scope=$1`, [scope, String(clock())])
    const n = rounds + warmups
    assert.deepEqual(row, { jobs: 2*n*count, due: n*count, blocked: n*count, events: 2*n })
    for (const action of ['create', 'cancel'] as const) {
      const samples = times[action]
      samples.sort((a,b) => a.ms-b.ms)
      assert.equal(new Set(samples.map(s => s.calls)).size, 1)
      if (!backlog && name === 'current' && count > 1) {
        const single = jobs.find(job => job.name === name && job.targets.length === 1)!
        assert.ok(samples[0].calls <= single.times[action][0].calls, 'extra bulk round trips')
      }
      const q = (p: number) => samples[Math.ceil(p * rounds) - 1].ms.toFixed(2)
      const bytes = samples.reduce((sum, s) => sum + s.bytes, 0) / rounds
      console.log([name,count,action,samples[0].calls,q(.5),q(.95),...(wal ? [bytes.toFixed(1)] : [])].join(','))
    }
  }
  if (wal) {
    const { rows } = await pool.query("SELECT pg_relation_size('reserve_core.deliveries_due') AS bytes")
    console.log('due_index_bytes', rows[0].bytes)
    if (backlog) await snapshot('queued', deliveriesPerScope, commandsPerScope, retained)
    for (const job of jobs) if (job.targets.length) await drain(job)
    if (backlog) await retireFixture(jobs[0], retained)
  }
}

async function drain({ scope, name, targets, storage, replay }: Job) {
  const revisions = new Map<string, number>()
  const consumers: EventConsumer[] = targets.map(consumer => ({
    name: consumer,
    deliver(event) {
      const key = consumer + '/' + event.id
      assert.equal(event.revision, (revisions.get(key) ?? 0) + 1)
      revisions.set(key, event.revision)
    },
  }))
  const workers = pools.map((db, i) => createReserve({
    storage: scope => storage(db, { scope }), clock,
    plugins: [{ name: 'probe', consumers: split ? consumers.filter((_, n) => n % pools.length === i) : consumers }],
  }))
  if (workers.length > 1) await Promise.all(pools.map(db => db.query('SELECT 1')))
  const before = await position()
  const start = performance.now()
  const initialCalls = calls
  let delivered = 0
  let skipped = 0
  let batches = 0
  // Wait for every worker before the outer finally closes its pool, even
  // when a peer fails while another acknowledgment is still in flight.
  const results = await Promise.allSettled(workers.map(async worker => {
    let count = 0
    for (;;) {
      const result = await worker.outbox.drainOutbox!({ scope, limit: 100 })
      assert.deepEqual(result.failures, [])
      if (!shared) assert.equal(result.skipped, 0)
      if (!result.delivered && !result.skipped) return count
      batches++
      count += result.delivered
      delivered += result.delivered
      skipped += result.skipped
    }
  }))
  const elapsedMs = performance.now() - start
  const queries = calls - initialCalls
  const distribution = results.map(result => {
    if (result.status === 'rejected') throw result.reason
    return result.value
  })
  if (split) assert(distribution.every(n => n === deliveriesPerScope / workers.length))
  const bytes = Number(await position() - before)
  if (backlog) {
    // At most 12 calls per lease + acknowledgment, one extra per promotion,
    // four per stale candidate and three per poll (one empty poll per worker).
    const budget = delivered * 12 + delivered / 2 + skipped * 4 + (batches + workers.length) * 3
    assert(queries <= budget, 'extra outbox round trips')
  }
  assert.equal(delivered, 2 * (rounds + warmups) * targets.length)
  assert.equal(revisions.size, delivered / 2)
  assert([...revisions.values()].every(revision => revision === 2))
  const { rows: [row] } = await pool.query(`
    SELECT count(*)::int AS receipts,
      count(*) FILTER (WHERE body->>'status'='delivered' AND NOT body ? 'job')::int AS acknowledged,
      sum(pg_column_size(body))::int AS body_bytes
    FROM reserve_core.deliveries WHERE scope=$1`, [scope])
  assert.equal(row.receipts, delivered)
  assert.equal(row.acknowledged, delivered)
  // Replaying both commands after drain must leave the journal unchanged.
  assert(replay)
  await replay()
  const { rows: [journal] } = await pool.query(`
    SELECT count(*)::int AS events, sum(pg_column_size(body))::int AS event_bytes,
      (SELECT count(*)::int FROM reserve_core.commands WHERE scope=$1) AS commands,
      (SELECT sum(pg_column_size(body))::int FROM reserve_core.commands WHERE scope=$1) AS command_bytes,
      (SELECT sum(pg_column_size(key))::int FROM reserve_core.deliveries WHERE scope=$1) AS delivery_key_bytes
    FROM reserve_core.events WHERE scope=$1`, [scope])
  assert.equal(journal.events, 2 * (rounds + warmups))
  assert.equal(journal.commands, journal.events)
  const { rows: [event] } = await pool.query(
    'SELECT body FROM reserve_core.events WHERE scope=$1 ORDER BY event_id LIMIT 1', [scope])
  for (const worker of workers) {
    await worker.outbox.dispatch!({ scope, event: event.body })
    assert.deepEqual(await worker.outbox.drainOutbox!({ scope }), { delivered: 0, skipped: 0, failures: [] })
  }
  console.log('drain', JSON.stringify({ name, consumers: targets.length, delivered, ...journal,
    layout: shared ? 'shared' : split ? 'split' : 'single', distribution, skipped,
    batches, queries, elapsedMs, walBytes: bytes,
    walBytesPerDelivery: +(bytes / delivered).toFixed(1), retainedBodyBytes: row.body_bytes }))
}

// Only one synthetic scope has an active outbox at a time. Relation sizes include
// reusable space. Count live rows separately from allocated bytes.
async function snapshot(phase: string, deliveries: number, eventRows: number, commands: number) {
  const { rows: [counts] } = await pool.query(`
    SELECT (SELECT count(*)::int FROM reserve_core.deliveries) AS deliveries,
      (SELECT count(*)::int FROM reserve_core.events) AS events,
      (SELECT count(*)::int FROM reserve_core.commands) AS commands`)
  assert.deepEqual(counts, { deliveries, events: eventRows, commands }, 'Unexpected outbox fixture size')
  const { rows } = await pool.query<{ name: string; table_bytes: number; index_bytes: number }>(`
    SELECT relname AS name, pg_table_size(relid)::float8 AS table_bytes,
      pg_indexes_size(relid)::float8 AS index_bytes
    FROM pg_stat_user_tables WHERE schemaname = 'reserve_core'
      AND relname IN ('commands','deliveries','events') ORDER BY relname`)
  assert.equal(rows.length, 3)
  const { rows: indexes } = await pool.query<{ name: string; bytes: number }>(`
    SELECT indexrelname AS name, pg_total_relation_size(indexrelid)::float8 AS bytes
    FROM pg_stat_user_indexes WHERE relid = 'reserve_core.deliveries'::regclass
    ORDER BY indexrelname`)
  console.log('snapshot', JSON.stringify({ phase, counts, rows, indexes }))
}

// Only this benchmark's closed scope can be retired. No more writers, manual
// dispatchers or external consumers exist after drain. Keep command receipts.
async function retireFixture({ scope, replay }: Job, retained: number) {
  assert(replay)
  await snapshot('drained', deliveriesPerScope, commandsPerScope, retained)
  const before = await position()
  await withPostgresTransaction(pool, async ({ client }) => {
    const removed = await client.query(`DELETE FROM reserve_core.deliveries
      WHERE scope=$1 AND body->>'status'='delivered' AND NOT body ? 'job'`, [scope])
    assert.equal(removed.rowCount, deliveriesPerScope)
    const retired = await client.query('DELETE FROM reserve_core.events WHERE scope=$1', [scope])
    assert.equal(retired.rowCount, commandsPerScope)
  })
  console.log('retire_wal_bytes', Number(await position() - before))
  await replay()
  await snapshot('retired', 0, 0, retained)
  await pool.query('VACUUM (ANALYZE) reserve_core.deliveries, reserve_core.events')
  await snapshot('vacuumed', 0, 0, retained)
}
