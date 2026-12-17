import test from 'node:test'
import assert from 'node:assert/strict'
import { measureAttempt, postgresWindow } from './waitlist-diagnostics.js'

test('checkout diagnostics classify writes, locks and commit without retaining SQL or parameters', async () => {
  const client = {
    on() {}, removeListener() {}, release() {},
    async query() { return { rows: [] } },
  }
  const pool = { query: client.query, connect: async () => client }
  const { stages } = await measureAttempt('match', async measured => {
    const tx = await measured.connect()
    for (const sql of ['BEGIN', 'SELECT pg_advisory_xact_lock(1)', 'SELECT 1 FOR SHARE',
      'WITH saved AS (INSERT INTO example VALUES ($1)) SELECT 1', 'SELECT 1', 'COMMIT']) {
      await tx.query(sql, ['private-value'])
    }
    tx.release()
    return null
  }, pool, true)
  assert.deepEqual(Object.keys(stages), ['checkout', 'begin', 'advisory', 'rowLock', 'writeSql', 'otherSql', 'commit'])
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
  for (const change of [{ version: '170000' }, { timing: 'off' }]) {
    await assert.rejects(postgresWindow(pool({ ...settings, ...change })), /PostgreSQL 16/)
  }
})
