// Wrap only the benchmark checkout. SQL text, arguments and identifiers never
// leave this function. Statement durations include transport and scheduling.

import type { Pool } from 'pg'

type Phase = 'checkout' | 'begin' | 'commit' | 'rollback' | 'advisory' | 'queueLock' | 'entryLock' | 'catalogLock' | 'rowLock' | 'writeSql' | 'otherSql'
type Stages = Partial<Record<Phase, number>>

function phase(sql: string): Phase {
  if (/^BEGIN/i.test(sql)) return 'begin'
  if (sql === 'COMMIT') return 'commit'
  if (sql === 'ROLLBACK') return 'rollback'
  if (/pg_advisory_xact_lock/i.test(sql)) return 'advisory'
  if (/FOR (UPDATE|SHARE)/i.test(sql)) {
    if (sql.includes('reserve_core.catalog')) return 'catalogLock'
    if (sql.includes('reserve_waitlist.entries')) {
      if (sql.includes('owner_id=$2')) return 'entryLock'
      if (sql.includes('queue=$2')) return 'queueLock'
    }
    return 'rowLock'
  }
  if (/^\s*(INSERT|UPDATE|DELETE|WITH saved AS)\b/i.test(sql)) return 'writeSql'
  return 'otherSql'
}

function measuredPool(pool: Pool, sample: Stages) {
  return {
    query: pool.query.bind(pool),
    async connect() {
      const start = performance.now()
      const client = await pool.connect()
      sample.checkout = (sample.checkout ?? 0) + performance.now() - start
      return {
        on: client.on.bind(client),
        removeListener: client.removeListener.bind(client),
        release: client.release.bind(client),
        async query(sql: string, values?: unknown[]) {
          const key = phase(sql)
          const before = performance.now()
          try {
            return await client.query(sql, values)
          } finally {
            sample[key] = (sample[key] ?? 0) + performance.now() - before
          }
        },
      }
    },
  }
}

export type DiagnosticPool = Pool | ReturnType<typeof measuredPool>

export async function measureAttempt<T>(
  operation: string,
  work: (pool: DiagnosticPool) => Promise<T>,
  pool: Pool,
  diagnostic: boolean,
) {
  const stages: Stages = {}
  const start = performance.now()
  const value = await work(diagnostic ? measuredPool(pool, stages) : pool)
  const total = performance.now() - start
  const outcome = operation === 'accept' ? (value ? 'accepted' : 'stale_revision')
    : operation === 'match' ? (value ? 'offer' : 'empty') : 'success'
  return { value, outcome, total, stages }
}

// Per-phase percentiles describe calls that executed that phase. They do
// not form a latency breakdown of any single transaction.
export function summarize(rows: (Stages & { total: number })[], diagnostic: boolean) {
  rows.sort((a, b) => a.total - b.total)
  const rank = (length: number, p: number) => Math.ceil(p * length) - 1
  const at = (p: number) => rows[rank(rows.length, p)]
  const totals = { n: rows.length, p50: at(.5).total, p95: at(.95), p99: at(.99).total }
  if (!diagnostic) return totals
  const samples = new Map<string, number[]>()
  for (const row of rows) {
    for (const [key, ms] of Object.entries(row)) {
      if (key === 'total') continue
      const values = samples.get(key) ?? []
      values.push(ms)
      samples.set(key, values)
    }
  }
  const stages = Object.fromEntries([...samples].map(([key, values]) => {
    values.sort((a, b) => a - b)
    const n = values.length
    return [key, { n, p50: values[rank(n, .5)], p95: values[rank(n, .95)],
      p99: values[rank(n, .99)], max: values[n - 1] }]
  }))
  return { ...totals, atP99: at(.99), slowest: rows.at(-1), stages,
    over500ms: rows.filter(row => row.total > 500).length }
}

// Only server time is used for the observed age of a pending lock. One
// sample per backend keeps the existing wait-event counts independent of
// the number of granted locks.
export async function sampleWaits(
  pool: Pool, application: string, waits: Record<string, number>, maxLockAgeMs: Record<string, number>,
) {
  const { rows } = await pool.query(`
    SELECT a.wait_event_type, a.wait_event, l.locktype,
      extract(epoch FROM clock_timestamp() - l.waitstart)::float8 * 1000 AS age
    FROM pg_stat_activity a
    LEFT JOIN pg_locks l ON l.pid = a.pid AND NOT l.granted
    WHERE a.application_name = $1 AND a.state = 'active'`, [application])
  for (const { wait_event_type, wait_event, locktype, age } of rows) {
    const key = wait_event_type ? wait_event_type + '.' + wait_event : 'active'
    waits[key] = (waits[key] ?? 0) + 1
    if (locktype && age != null)
      maxLockAgeMs[locktype] = Math.max(maxLockAgeMs[locktype] ?? 0, age)
  }
}

// PostgreSQL 17 moved checkpoint counters out of pg_stat_bgwriter.
// Keep version-specific diagnostics opt-in and read-only.
export async function postgresWindow(pool: Pool) {
  const { rows: [settings] } = await pool.query(`
    SELECT current_setting('server_version_num') AS version,
      current_setting('track_wal_io_timing') AS timing,
      current_setting('checkpoint_timeout') AS timeout,
      current_setting('synchronous_commit') AS synchronous_commit,
      current_setting('fsync') AS fsync`)
  const major = Math.floor(Number(settings.version) / 10000)
  if (![16, 17].includes(major) || settings.timing !== 'on')
    throw Error('Use PostgreSQL 16 or 17 with track_wal_io_timing enabled for --wal')
  const checkpoints = major === 16
    ? `checkpoints_timed, checkpoints_req, checkpoint_write_time, checkpoint_sync_time,
       buffers_checkpoint, buffers_backend, b.stats_reset::text AS writer_reset
       FROM pg_stat_wal w CROSS JOIN pg_stat_bgwriter b`
    : `num_timed AS checkpoints_timed, num_requested AS checkpoints_req,
       write_time AS checkpoint_write_time, sync_time AS checkpoint_sync_time,
       buffers_written AS buffers_checkpoint, c.stats_reset::text AS writer_reset
       FROM pg_stat_wal w CROSS JOIN pg_stat_checkpointer c`
  async function snapshot() {
    const { rows: [row] } = await pool.query(`
      SELECT wal_records, wal_fpi, wal_bytes, wal_buffers_full, wal_write, wal_sync,
        wal_write_time, wal_sync_time, w.stats_reset::text AS wal_reset, ${checkpoints}`)
    return row
  }
  const start = await snapshot()
  return async () => {
    const end = await snapshot()
    const delta: Record<string, number> = {}
    for (const key of Object.keys(end)) {
      if (key.endsWith('_reset')) {
        if (String(start[key]) !== String(end[key])) throw Error('Statistics reset during window')
        continue
      }
      // pg returns bigint and numeric counters as strings. Subtract before
      // converting to avoid losing small deltas on a long-running cluster.
      const value = typeof end[key] === 'string'
        ? Number(BigInt(end[key]) - BigInt(start[key]))
        : end[key] - start[key]
      if (!Number.isFinite(value) || value < 0) throw Error('Invalid counter delta for ' + key)
      delta[key] = value
    }
    return { settings, delta }
  }
}
