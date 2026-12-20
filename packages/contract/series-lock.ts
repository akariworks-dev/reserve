import assert from 'node:assert/strict'
import { Client, type ClientBase, type QueryResult } from 'pg'
import { waitForLock } from './postgres-lock.ts'

type Sample = {
  scope: string
  waiting?: Promise<QueryResult<{ acquired: number }>>
  started?: number
}

// A separate session attempts to lock the same catalog row just after the
// writer acquires it. Both timestamps come from the server, in milliseconds.
export async function lockProbe(connectionString: string) {
  const waiter = new Client({ connectionString, statement_timeout: 15000 })
  await waiter.connect()
  const { rows: [{ pid }] } = await waiter.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
  let armed: Sample | undefined
  return {
    close: () => waiter.end(),
    async measure<T>(scope: string, write: () => Promise<T>) {
      assert(!armed)
      const sample: Sample = { scope }
      armed = sample
      try {
        const result = await write()
        assert(sample.waiting && sample.started !== undefined, 'No catalog lock observed')
        const { rows } = await sample.waiting
        const ms = rows[0].acquired - sample.started
        assert(ms > 0)
        return { result, ms }
      } finally {
        armed = undefined
      }
    },
    async afterLock(writer: ClientBase) {
      if (!armed || armed.waiting) return
      const sample = armed
      sample.waiting = waiter.query<{ acquired: number }>(`
        WITH locked AS MATERIALIZED (
          SELECT ref FROM reserve_core.catalog
          WHERE scope=$1 AND kind='resources' AND ref='staff0' FOR UPDATE
        )
        SELECT (extract(epoch FROM clock_timestamp()) * 1000)::float8 AS acquired FROM locked
      `, [sample.scope])
      sample.started = await waitForLock(writer, sample.waiting, {
        waiter: pid, operation: 'series catalog probe', measure: true,
      })
    },
  }
}
