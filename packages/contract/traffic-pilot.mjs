import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

// Hand the released permit directly to the oldest waiter. A new arrival
// must not overtake it between release and its next microtask.
export function admission(limit) {
  assert(Number.isInteger(limit) && limit > 0)
  const waiting = []
  let free = limit
  return async work => {
    if (free) free--
    else await new Promise(resolve => waiting.push(resolve))
    try {
      return await work()
    } finally {
      if (waiting.length) waiting.shift()()
      else free++
    }
  }
}

export function pilotCases() {
  const cases = [
    { clients: 100, processes: 2 },
    { clients: 100, processes: 4 },
    { clients: 500, processes: 4 },
    { clients: 500, processes: 2 },
  ].map(c => ({ ...c, seconds: 225, cap: 0 }))
  // Short paired control for admission, keeping processes and clients fixed.
  const gate = [0, 32, 32, 0].map(cap => ({ clients: 500, processes: 2, seconds: 60, cap }))
  return [...cases, ...cases.toReversed(), ...gate]
}

// The observer has its own connection outside the application pool.
// PostgreSQL publishes cumulative counters asynchronously. Prefer window
// deltas to interpreting individual waves as exact accounting boundaries.
export async function counters(db) {
  const { rows: [row] } = await db.query(`
    SELECT wal_bytes::float8, wal_buffers_full::float8, num_done::float8,
      c.write_time AS checkpoint_write_ms, c.sync_time AS checkpoint_sync_ms,
      io.* FROM pg_stat_wal CROSS JOIN pg_stat_checkpointer c CROSS JOIN (
        SELECT sum(fsyncs)::float8 AS syncs, sum(fsync_time) AS sync_ms,
          sum(write_time) AS write_ms FROM pg_stat_io WHERE object='wal'
      ) io`)
  const cpu = await readFile('/sys/fs/cgroup/cpu.stat', 'utf8')
  return { ...row, cpu_us: Number(cpu.match(/^usage_usec (\d+)/m)[1]), at: Date.now() }
}
