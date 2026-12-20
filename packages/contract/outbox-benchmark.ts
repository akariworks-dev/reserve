// Alternate variants on one connection. Measure complete commands, including commit.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { createReserve, type Engine, type EventConsumer, type Receipt } from '@akariworks/reserve'
import { installPostgres, createPostgresStorage } from '@akariworks/reserve-postgres'
import { catalog, clock, stage, visits } from './fixtures.js'

const connectionString = process.env.RESERVE_TEST_PG
assert(connectionString, 'Set RESERVE_TEST_PG to an isolated local reserve_contract database')
const target = new URL(connectionString)
assert(['postgres:', 'postgresql:'].includes(target.protocol))
assert.equal(target.hostname, '127.0.0.1')
assert.equal(target.pathname, '/reserve_contract')
assert.equal(target.search, '')
const wal = process.argv.includes('--wal')
const baseline = process.argv.slice(2).find(arg => arg !== '--wal')
const variants: [string, typeof createPostgresStorage][] = [['current', createPostgresStorage]]
if (baseline) variants.unshift(['baseline', (await import(baseline)).createPostgresStorage])
let calls = 0
const pool = new Pool({ connectionString, max: 1 })
pool.on('connect', client => {
  client.query = new Proxy(client.query, {
    apply(query, receiver, args) {
      calls++
      return Reflect.apply(query, receiver, args)
    },
  })
})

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
const jobs: Job[] = []
const rounds = 60
const warmups = 8
try {
  await installPostgres(pool)
  console.log(process.version, (await pool.query('SHOW server_version')).rows[0].server_version)
  for (const count of [0, 1, 4, 16]) {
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
      if (name === 'current' && count > 1) {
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
    for (const job of jobs) if (job.targets.length) await drain(job)
  }
} finally {
  await pool.end()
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
  const worker = createReserve({
    storage: scope => storage(pool, { scope }), clock, plugins: [{ name: 'probe', consumers }],
  })
  const before = await position()
  let delivered = 0
  for (;;) {
    const result = await worker.drainOutbox!({ scope, limit: 100 })
    assert.deepEqual(result.failures, [])
    assert.equal(result.skipped, 0)
    if (!result.delivered) break
    delivered += result.delivered
  }
  const bytes = Number(await position() - before)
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
  await worker.dispatch!({ scope, event: event.body })
  assert.deepEqual(await worker.drainOutbox!({ scope }), { delivered: 0, skipped: 0, failures: [] })
  console.log('drain', JSON.stringify({ name, consumers: targets.length, delivered, ...journal,
    walBytesPerDelivery: +(bytes / delivered).toFixed(1), retainedBodyBytes: row.body_bytes }))
}
