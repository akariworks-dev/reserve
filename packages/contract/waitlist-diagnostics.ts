// Wrap only the benchmark checkout. No SQL, parameters or backend IDs
// are included in the benchmark output. Statement durations include transport and scheduling.

import type { Pool } from 'pg'

type Phase = 'checkout' | 'begin' | 'commit' | 'rollback' | 'advisory'
  | 'ownerLock' | 'commandLock' | 'dayGate' | 'poolQuery'
  | 'creationRead' | 'combinedWrite' | 'commandRead' | 'catalogRead' | 'busyRead' | 'journalWrite'
  | 'queueLock' | 'entryLock' | 'catalogLock' | 'rowLock' | 'writeSql' | 'otherSql'
type Stages = Partial<Record<Phase, number>>

function phase(sql: string, values?: unknown[]): Phase {
  if (/^BEGIN/i.test(sql)) return 'begin'
  if (sql === 'COMMIT') return 'commit'
  if (sql === 'ROLLBACK') return 'rollback'
  if (/pg_advisory_xact_lock/i.test(sql)) {
    if (sql.includes("'reserve_core.keys'") && values?.[1] === 'owner') return 'ownerLock'
    if (sql.includes("'reserve_core.commands'")) return 'commandLock'
    if (sql.includes("'reserve_core.resource_days'")) return 'dayGate'
    return 'advisory'
  }
  if (/FOR (UPDATE|SHARE)/i.test(sql)) {
    if (sql.includes('reserve_core.catalog')) return 'catalogLock'
    if (sql.includes('reserve_waitlist.entries')) {
      if (sql.includes('owner_id=$2')) return 'entryLock'
      if (sql.includes('queue=$2')) return 'queueLock'
    }
    return 'rowLock'
  }
  if (/^WITH prior_command AS/i.test(sql)) return 'creationRead'
  if (/^WITH saved AS/i.test(sql) && sql.includes('INSERT INTO reserve_core.commands')) return 'combinedWrite'
  if (/^WITH recorded AS/i.test(sql)) return 'journalWrite'
  if (/^SELECT body FROM reserve_core\.commands/i.test(sql)) return 'commandRead'
  if (/^SELECT ref, body FROM reserve_core\.catalog/i.test(sql)) return 'catalogRead'
  if (/^SELECT resource, low, high, units, expires FROM reserve_core\.allocations/i.test(sql)) return 'busyRead'
  if (/^\s*(INSERT|UPDATE|DELETE|WITH saved AS)\b/i.test(sql)) return 'writeSql'
  return 'otherSql'
}

type Trace = { backend?: number; startedAt?: number }

type Span = { phase: Phase; offsetMs: number; durationMs: number }
export type AttemptDetail = {
  startedAt: number
  total: number
  outsideMs: number
  spans: Span[]
  commit?: CommitSample
}

// Concurrent queries may overlap. Only count uncovered time once.
function detail(start: number, total: number, spans: Span[]): AttemptDetail {
  let coveredUntil = 0, gaps = 0
  for (const span of spans.sort((a, b) => a.offsetMs - b.offsetMs)) {
    gaps += Math.max(0, span.offsetMs - coveredUntil)
    coveredUntil = Math.max(coveredUntil, span.offsetMs + span.durationMs)
  }
  return { startedAt: performance.timeOrigin + start, total,
    outsideMs: gaps + Math.max(0, total - coveredUntil), spans }
}

function measuredPool(pool: Pool, sample: Stages, origin: number, spans: Span[], trace?: Trace) {
  function record(phase: Phase, start: number) {
    const durationMs = performance.now() - start
    sample[phase] = (sample[phase] ?? 0) + durationMs
    spans.push({ phase, offsetMs: start - origin, durationMs })
  }
  return {
    async query(sql: string, values?: unknown[]) {
      const start = performance.now()
      try {
        return await pool.query(sql, values)
      } finally {
        record('poolQuery', start)
      }
    },
    async connect() {
      const start = performance.now()
      const client = await pool.connect()
      if (trace) {
        if (sample.checkout !== undefined || !('processID' in client) || typeof client.processID !== 'number') {
          client.release()
          throw Error('Commit tracing requires one identifiable checkout per attempt')
        }
        trace.backend = client.processID
      }
      record('checkout', start)
      return {
        on: client.on.bind(client),
        removeListener: client.removeListener.bind(client),
        release: client.release.bind(client),
        async query(sql: string | { text: string; name: string; values?: unknown[] }, values?: unknown[]) {
          const key = typeof sql === 'string' ? phase(sql, values) : phase(sql.text, sql.values)
          if (trace && key === 'commit') {
            if (trace.startedAt !== undefined) throw Error('Commit tracing requires a single transaction')
            trace.startedAt = Date.now()
          }
          const before = performance.now()
          try {
            return await (typeof sql === 'string' ? client.query(sql, values) : client.query(sql))
          } finally {
            record(key, before)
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
  traceCommits = false,
) {
  const trace: Trace | undefined = traceCommits ? {} : undefined
  const stages: Stages = {}
  const spans: Span[] = []
  const start = performance.now()
  const value = await work(diagnostic || trace ? measuredPool(pool, stages, start, spans, trace) : pool)
  const total = performance.now() - start
  const outcome = operation === 'accept' ? (value ? 'accepted' : 'stale_revision')
    : operation === 'match' ? (value ? 'offer' : 'empty') : 'success'
  const timing = trace || (diagnostic && total > 500) ? detail(start, total, spans) : undefined
  return { value, outcome, total, stages, trace, timing }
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
  if (![16, 17, 18, 19].includes(major) || settings.timing !== 'on')
    throw Error('Use PostgreSQL 16 through 19 with track_wal_io_timing enabled for --wal')
  const checkpoints = major === 16
    ? `checkpoints_timed, checkpoints_req, checkpoint_write_time, checkpoint_sync_time,
       buffers_checkpoint, buffers_backend, b.stats_reset::text AS writer_reset
       FROM pg_stat_wal w CROSS JOIN pg_stat_bgwriter b`
    : `num_timed AS checkpoints_timed, num_requested AS checkpoints_req,
       write_time AS checkpoint_write_time, sync_time AS checkpoint_sync_time,
       buffers_written AS buffers_checkpoint, c.stats_reset::text AS writer_reset
       FROM pg_stat_wal w CROSS JOIN pg_stat_checkpointer c`
  // Since 18 the I/O counters span multiple backend types and contexts.
  const io = major >= 18 ? `CROSS JOIN (
    SELECT sum(writes) AS wal_write, sum(fsyncs) AS wal_sync,
      sum(write_time) AS wal_write_time, sum(fsync_time) AS wal_sync_time,
      max(stats_reset)::text AS io_reset
    FROM pg_stat_io WHERE object = 'wal'
  ) io` : ''
  async function snapshot() {
    const { rows: [row] } = await pool.query(`
      SELECT wal_records, wal_fpi, wal_bytes, wal_buffers_full, wal_write, wal_sync,
        wal_write_time, wal_sync_time, w.stats_reset::text AS wal_reset,
        ${io ? 'io_reset,' : ''} ${checkpoints} ${io}`)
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

type CommitSample = {
  operation: string
  outcome: string
  startedAt: number
  clientMs: number
  serverMs: number
  outsideMs: number
}

export type CommitSummary = {
  n: number
  missing: number
  maxClient?: CommitSample
  maxServer?: CommitSample
  maxOutside?: CommitSample
}

// Read the last statement only at a barrier between batches. A backend used
// twice in one batch cannot identify both operations, so discard both matches.
export async function commitTimes(
  observer: Pool, application: string, operation: string,
  attempts: { stages: Stages; trace?: Trace; outcome: string; timing?: AttemptDetail }[],
  summary: CommitSummary,
) {
  const counts = new Map<number, number>()
  for (const { trace } of attempts) {
    if (!trace?.backend) throw Error('Missing backend for commit tracing')
    counts.set(trace.backend, (counts.get(trace.backend) ?? 0) + 1)
  }
  const { rows } = await observer.query<{ pid: number; ms: number }>(`
    SELECT pid, extract(epoch FROM state_change - query_start)::float8 * 1000 AS ms
    FROM pg_stat_activity
    WHERE application_name = $1 AND state = 'idle' AND query = 'COMMIT'
      AND state_change >= query_start`, [application])
  const server = new Map(rows.map(row => [row.pid, row.ms]))
  for (const { stages, trace, outcome, timing } of attempts) {
    const clientMs = stages.commit
    if (clientMs === undefined) continue
    const serverMs = trace?.backend && server.get(trace.backend)
    if (!trace?.backend || counts.get(trace.backend) !== 1 || serverMs === undefined || trace.startedAt === undefined) {
      summary.missing++
      continue
    }
    const sample = { operation, outcome, startedAt: trace.startedAt, clientMs, serverMs, outsideMs: clientMs - serverMs }
    if (timing) timing.commit = sample
    summary.n++
    if (!summary.maxClient || clientMs > summary.maxClient.clientMs) summary.maxClient = sample
    if (!summary.maxServer || serverMs > summary.maxServer.serverMs) summary.maxServer = sample
    if (!summary.maxOutside || sample.outsideMs > summary.maxOutside.outsideMs) summary.maxOutside = sample
  }
}
