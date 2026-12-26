import { setTimeout as sleep } from 'node:timers/promises'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { createPostgresStorage, withPostgresTransaction } from '@akariworks/reserve-postgres'
import assert from 'node:assert/strict'
import { commitTimes, measureAttempt, sampleWaits } from './waitlist-diagnostics.ts'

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
        }), worker, true, true)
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
    const result = await attempt
    const { stages, total } = result
    const observed = { n: 0, missing: 0 }
    await commitTimes(observer, application, 'join', [result], observed)
    assert.equal(observed.missing, 0)
    assert.equal(observed.n, 1)
    assert(observed.maxClient.serverMs >= 20, 'deferred work must be visible on the server')
    assert.equal(observed.maxClient.clientMs, stages.commit)
    await worker.query('SELECT 1')
    const replaced = { n: 0, missing: 0 }
    await commitTimes(observer, application, 'join', [result], replaced)
    assert.deepEqual(replaced, { n: 0, missing: 1 })
    assert(ages.advisory >= 25)
    assert(waits['Lock.advisory'] >= 1)
    for (const phase of ['checkout', 'advisory', 'otherSql', 'commit']) assert(stages[phase] >= 20, phase)
    assert(Object.values(stages).reduce((a, b) => a + b, 0) <= total)
    t.diagnostic(JSON.stringify({ total, stages, ages }))
  })

test('native checkout reports time queued behind a busy pool client',
  { skip: !connectionString && 'set RESERVE_TEST_PG' }, async t => {
    const target = new URL(connectionString)
    assert.equal(target.hostname, '127.0.0.1')
    assert.equal(target.pathname, '/reserve_contract')
    assert.equal(target.search, '')
    const pool = new Pool({ connectionString, max: 1, connectionTimeoutMillis: 5000 })
    t.after(() => pool.end())
    const samples = []
    const store = createPostgresStorage(pool, { scope: randomUUID(), onCheckout: s => samples.push(s) })
    const held = await pool.connect()
    const result = store.transaction(async () => 'ok')
    try {
      await sleep(30)
    } finally {
      held.release()
    }
    assert.equal(await result, 'ok')
    assert.equal(samples.length, 1)
    assert.equal(samples[0].acquired, true)
    assert(samples[0].waitMs >= 20)
    const { heldMs, commitMs } = samples[0]
    assert(heldMs > 0 && commitMs > 0 && heldMs >= commitMs)
  })
