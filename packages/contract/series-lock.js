import assert from 'node:assert/strict'
import { Client } from 'pg'

// A separate session attempts to lock the same catalog row just after the
// writer acquires it. Both timestamps come from the server, in milliseconds.
export async function lockProbe(connectionString) {
  const waiter = new Client({ connectionString, statement_timeout: 15000 })
  await waiter.connect()
  let armed
  return {
    close: () => waiter.end(),
    async measure(scope, write) {
      assert(!armed)
      const sample = { scope }
      armed = sample
      try {
        const result = await write()
        assert(sample.waiting, 'No catalog lock observed')
        const { rows } = await sample.waiting
        const ms = rows[0].acquired - sample.started
        assert(ms > 0)
        return { result, ms }
      } finally {
        armed = undefined
      }
    },
    async afterLock(writer) {
      if (!armed || armed.waiting) return
      const sample = armed
      sample.waiting = waiter.query(`
        WITH locked AS MATERIALIZED (
          SELECT ref FROM reserve_core.catalog
          WHERE scope=$1 AND kind='resources' AND ref='staff0' FOR UPDATE
        )
        SELECT (extract(epoch FROM clock_timestamp()) * 1000)::float8 AS acquired FROM locked
      `, [sample.scope])
      // A failure must let the writer roll back before waiting for the probe.
      sample.waiting.catch(() => {})
      for (let attempt = 0; attempt < 100; attempt++) {
        const { rows } = await writer.query(`
          SELECT (extract(epoch FROM waitstart) * 1000)::float8 AS started
          FROM pg_locks WHERE pid=$1 AND NOT granted AND waitstart IS NOT NULL
            AND pg_backend_pid() = ANY(pg_blocking_pids($1))
        `, [waiter.processID])
        if (rows.length) {
          sample.started = rows[0].started
          return
        }
      }
      throw Error('The competing session did not wait for the writer')
    },
  }
}
