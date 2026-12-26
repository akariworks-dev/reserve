import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { createReserve } from '@akariworks/reserve'
import { createAdmin } from '@akariworks/reserve/admin'
import { createPostgresStorage, installPostgres } from '@akariworks/reserve-postgres'
import { createWaitlist, installWaitlist } from '@akariworks/reserve-waitlist'
import { deadline, preference, queueId } from '../waitlist/preference.js'
import { catalog, clock, stage, visits } from './fixtures.ts'
import { localDatabase } from './pg-benchmark.mjs'

const limit = 25
const samplesPerCase = 21
const iso = minutes => new Date(Date.parse(stage.startTime) + minutes * 60000).toISOString()

// Up to 500 × 200 distinct same-day windows, all including 09:00 UTC.
function windowRow(i) {
  const choice = preference({ window: { serviceId: 'other', resourceIds: [stage.resource],
    from: iso(-(i % 500)), to: iso(1 + Math.floor(i / 500)) } })
  return { choice, queue: queueId(choice), due: deadline(choice) }
}

async function seed(pool, scope, queues, depth) {
  const batch = Math.floor(4000 / depth)
  for (let i = 0; i < queues; i += batch) {
    const windows = Array.from({ length: Math.min(batch, queues - i) }, (_, j) => windowRow(i + j))
    await pool.query(`
      WITH members AS (
        SELECT gen_random_uuid()::text AS id, choice, queue, due, priority
        FROM jsonb_to_recordset($2::jsonb) AS w(choice jsonb, queue text, due bigint)
        CROSS JOIN generate_series(1, $3::int) AS p(priority)
      ), inserted AS (
        INSERT INTO reserve_waitlist.entries
          (scope, entry_id, owner_id, queue, priority, joined_at, state, due_at)
        SELECT $1, id, gen_random_uuid()::text, queue, priority, $4,
          choice || jsonb_build_object('entryId', id, 'status', 'waiting', 'revision', 1), due
        FROM members RETURNING scope, entry_id, owner_id, state
      ), commands AS (
        INSERT INTO reserve_waitlist.commands (scope, actor, command_key, intent, receipt)
        SELECT scope, owner_id, 'join', jsonb_build_object('action', 'join', 'window', state->'window'), state
        FROM inserted
      )
      INSERT INTO reserve_waitlist.outbox (scope, entry_id, event_id, revision, status)
      SELECT scope, entry_id, gen_random_uuid(), 1, 'waiting' FROM inserted`,
    [scope, JSON.stringify(windows), depth, clock()])
  }
  await pool.query('ANALYZE reserve_waitlist.entries')
  const { rows } = await pool.query(`
    SELECT queue, count(*)::int AS depth FROM reserve_waitlist.entries
    WHERE scope=$1 AND state->>'status'='waiting' AND due_at>$2
    GROUP BY queue ORDER BY queue`, [scope, clock()])
  assert.equal(rows.length, queues)
  assert(rows.every(row => row.depth === depth))
  return rows.map(row => row.queue)
}

async function run(pool, entries, queues) {
  const scope = randomUUID()
  const depth = entries / queues
  const storage = createPostgresStorage(pool, { scope })
  const fixture = catalog(1)
  for (const slot of fixture.resources[0].schedules[0].recurringSlots) slot.endTime = '10:00'
  await createAdmin(storage).catalog.apply(fixture)
  const reserve = { clock, settings: { slotStepMinutes: 60 } }
  const { bookings } = createReserve({ storage: () => storage, ...reserve }).forRequest({ scope, principal: 'blocker' })
  const { id, revision } = await bookings.create({ key: 'book', plan: visits([{ ...stage, service: 'other' }]) })
  const started = performance.now()
  const keys = await seed(pool, scope, queues, depth)
  const seedMs = Math.round(performance.now() - started)
  let heads = 0
  const worker = createWaitlist({ pool, scope, reserve, context() {
    heads++
    return { timezone: 'UTC' }
  } })

  async function poll(position) {
    heads = 0
    const after = keys[position - 1]
    const start = performance.now()
    const result = await worker.poll({ after, limit })
    const ms = performance.now() - start
    assert.equal(heads, limit)
    assert.equal(result.after, keys[position + limit - 1])
    assert.deepEqual(result.errors, [])
    assert.deepEqual(result.offers, [])
    assert.deepEqual(result.expired, [])
    return { position, ms: +ms.toFixed(3) }
  }
  await poll(0)
  await poll(queues - limit)
  const samples = []
  for (let i = 0; i < samplesPerCase; i++)
    samples.push(await poll(Math.floor((queues - limit) * i / (samplesPerCase - 1))))

  // A real cancellation must allow the first queue's highest priority entry to win.
  await bookings.cancel({ id, revision, key: 'cancel' })
  const page = await worker.poll({ limit })
  assert.deepEqual(page.errors, [])
  assert.equal(page.offers.length, 1)
  const { rows } = await pool.query(`
    SELECT queue, priority, entry_id FROM reserve_waitlist.entries
    WHERE scope=$1 AND state->>'status'='offered' AND hold IS NOT NULL`, [scope])
  assert.deepEqual(rows, [{ queue: keys[0], priority: depth, entry_id: page.offers[0].entryId }])
  const times = samples.map(s => s.ms).sort((a, b) => a - b)
  const percentile = p => times[Math.ceil(times.length * p) - 1]
  return { scope, entries, queues, depth, limit, seedMs,
    pollMs: { p50: percentile(.5), p95: percentile(.95), max: times.at(-1) }, samples }
}

const pool = new Pool({ connectionString: localDatabase(), max: 1, idleTimeoutMillis: 0 })
try {
  await installPostgres(pool)
  await installWaitlist(pool)
  for (const entries of [1000, 10000, 100000]) {
    for (const queues of [100, entries]) console.log(JSON.stringify(await run(pool, entries, queues)))
  }
} finally {
  await pool.end()
}
