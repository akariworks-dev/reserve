import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { Pool } from 'pg'
import { withPostgresTransaction } from '@akariworks/reserve-postgres'
import assert from 'node:assert/strict'
import { measureAttempt, postgresWindow, sampleWaits, summarize } from './waitlist-diagnostics.ts'

test('checkout diagnostics classify writes, locks and commit without retaining SQL or parameters', async () => {
  const client = {
    on() {}, removeListener() {}, release() {},
    async query() { return { rows: [] } },
  }
  const pool = { query: client.query, connect: async () => client }
  const { stages } = await measureAttempt('match', async measured => {
    const tx = await measured.connect()
    for (const sql of ['BEGIN', 'SELECT pg_advisory_xact_lock(1)', 'SELECT 1 FOR SHARE',
      'SELECT state FROM reserve_waitlist.entries WHERE owner_id=$2 FOR UPDATE',
      'SELECT state FROM reserve_waitlist.entries WHERE queue=$2 FOR UPDATE SKIP LOCKED',
      'SELECT ref FROM reserve_core.catalog FOR SHARE',
      'WITH saved AS (INSERT INTO example VALUES ($1)) SELECT 1', 'SELECT 1', 'COMMIT']) {
      await tx.query(sql, ['private-value'])
    }
    tx.release()
    return null
  }, pool, true)
  assert.deepEqual(Object.keys(stages), ['checkout', 'begin', 'advisory', 'rowLock',
    'entryLock', 'queueLock', 'catalogLock', 'writeSql', 'otherSql', 'commit'])
  assert(Object.values(stages).every(n => Number.isFinite(n) && n >= 0))
})

test('WAL samples accept pg numeric strings and reject resets or unsupported settings', async () => {
  const settings = { version: '160016', timing: 'on' }
  const pool = (...rows) => ({ query: async () => ({ rows: [rows.shift()] }) })
  const start = { wal_bytes: '100', wal_reset: 'first', wal_sync_time: 2 }
  const end = { ...start, wal_bytes: '123', wal_sync_time: 3.5 }
  const finish = await postgresWindow(pool(settings, start, end))
  assert.deepEqual((await finish()).delta, { wal_bytes: 23, wal_sync_time: 1.5 })
  for (const change of [{ wal_reset: 'second' }, { wal_bytes: '99' }]) {
    const read = await postgresWindow(pool(settings, start, { ...end, ...change }))
    await assert.rejects(read(), /reset|counter delta/)
  }
  for (const change of [{ version: '180000' }, { timing: 'off' }]) {
    await assert.rejects(postgresWindow(pool({ ...settings, ...change })), /PostgreSQL 16/)
  }
})

test('stage tails are independent of total ranks and absent phases are not zeros', () => {
  const rows = [
    { total: 501, checkout: 490, commit: 1 },
    { total: 500, checkout: 1, rollback: 498 },
    { total: 200, checkout: 2, commit: 190 },
  ]
  const summary = summarize(rows, true)
  assert.equal(summary.over500ms, 1)
  assert.equal(summary.p95.commit, 1)
  assert.deepEqual(summary.stages.commit, { n: 2, p50: 1, p95: 190, p99: 190, max: 190 })
  assert.equal(summary.stages.rollback.n, 1)
  assert.equal(summary.stages.checkout.p50, 2)
  assert.deepEqual(summarize([{ total: 1 }], false), { n: 1, p50: 1, p95: { total: 1 }, p99: 1 })
})

test('PostgreSQL 17 checkpoint counters and large WAL values retain small changes', async () => {
  const responses = [
    { version: '170012', timing: 'on' },
    { wal_bytes: '9007199254740992', checkpoints_req: '5' },
    { wal_bytes: '9007199254740993', checkpoints_req: '7' },
  ]
  const finish = await postgresWindow({ query: async sql => {
    if (responses.length < 3) assert.match(sql, /pg_stat_checkpointer/)
    return { rows: [responses.shift()] }
  } })
  assert.deepEqual((await finish()).delta, { wal_bytes: 1, checkpoints_req: 2 })
})

const connectionString = process.env.RESERVE_TEST_PG
test('a queued checkout, a blocked statement, SQL and deferred work at commit are timed separately',
  { skip: !connectionString && 'set RESERVE_TEST_PG' }, async t => {
    const target = new URL(connectionString)
    assert.equal(target.hostname, '127.0.0.1')
    assert.equal(target.pathname, '/reserve_contract')
    assert.equal(target.search, '')
    const application = randomUUID()
    const worker = new Pool({ connectionString, application_name: application, max: 1, statement_timeout: 10000 })
    const observer = new Pool({ connectionString, max: 2 })
    t.after(() => Promise.all([worker.end(), observer.end()]))

    // Hold the only worker connection. The trigger runs on COMMIT, without
    // changing durability settings or adding persistent database objects.
    await worker.query(`
      CREATE TEMP TABLE probe (id int);
      CREATE FUNCTION pg_temp.pause_commit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN PERFORM pg_sleep(0.03); RETURN NEW; END $$;
      CREATE CONSTRAINT TRIGGER pause_commit AFTER INSERT ON probe
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pg_temp.pause_commit()`)
    const waits = {}
    const ages = {}
    let attempt
    await withPostgresTransaction(observer, async ({ client }) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [application])
      const held = await worker.connect()
      try {
        attempt = measureAttempt('join', measured => withPostgresTransaction(measured, async tx => {
          await tx.client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [application])
          await tx.client.query('SELECT pg_sleep(0.03)')
          await tx.client.query('INSERT INTO probe VALUES (1)')
        }), worker, true)
        attempt.catch(() => {}) // Await the result after releasing the blocker.
        await sleep(30)
      } finally {
        held.release()
      }
      for (let i = 0; i < 200; i++) {
        await sampleWaits(observer, application, waits, ages)
        if (ages.advisory >= 25) break
        await sleep(5)
      }
    })
    const { stages, total } = await attempt
    assert(ages.advisory >= 25)
    assert(waits['Lock.advisory'] >= 1)
    for (const phase of ['checkout', 'advisory', 'otherSql', 'commit']) assert(stages[phase] >= 20, phase)
    assert(Object.values(stages).reduce((a, b) => a + b, 0) <= total)
    t.diagnostic(JSON.stringify({ total, stages, ages }))
  })
