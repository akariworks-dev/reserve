// Wrap only the benchmark checkout. SQL text, arguments and identifiers never
// leave this function. Statement durations include transport and scheduling.

function phase(sql) {
  if (/^BEGIN/i.test(sql)) return 'begin'
  if (sql === 'COMMIT' || sql === 'ROLLBACK') return sql.toLowerCase()
  if (/pg_advisory_xact_lock/i.test(sql)) return 'advisory'
  if (/FOR (UPDATE|SHARE)/i.test(sql)) return 'rowLock'
  if (/^\s*(INSERT|UPDATE|DELETE|WITH saved AS)\b/i.test(sql)) return 'writeSql'
  return 'otherSql'
}

function measuredPool(pool, sample) {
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
        async query(sql, ...args) {
          const key = phase(sql)
          const before = performance.now()
          try {
            return await client.query(sql, ...args)
          } finally {
            sample[key] = (sample[key] ?? 0) + performance.now() - before
          }
        },
      }
    },
  }
}

export async function measureAttempt(operation, work, pool, diagnostic) {
  const stages = {}
  const start = performance.now()
  const value = await work(diagnostic ? measuredPool(pool, stages) : pool)
  const total = performance.now() - start
  const outcome = operation === 'accept' ? (value ? 'accepted' : 'stale_revision')
    : operation === 'match' ? (value ? 'offer' : 'empty') : 'success'
  return { value, outcome, total, stages }
}

// PostgreSQL 16 reports checkpoints through pg_stat_bgwriter.
// Keep version-specific diagnostics opt-in and read-only.
export async function postgresWindow(pool) {
  const { rows: [settings] } = await pool.query(`
    SELECT current_setting('server_version_num') AS version,
      current_setting('track_wal_io_timing') AS timing,
      current_setting('checkpoint_timeout') AS timeout,
      current_setting('synchronous_commit') AS synchronous_commit,
      current_setting('fsync') AS fsync`)
  if (Math.floor(Number(settings.version) / 10000) !== 16 || settings.timing !== 'on')
    throw Error('Use PostgreSQL 16 with track_wal_io_timing enabled for --wal')
  async function snapshot() {
    const { rows: [row] } = await pool.query(`
      SELECT wal_records, wal_fpi, wal_bytes, wal_buffers_full, wal_write, wal_sync,
        wal_write_time, wal_sync_time, checkpoints_timed, checkpoints_req,
        checkpoint_write_time, checkpoint_sync_time, buffers_checkpoint, buffers_backend,
        w.stats_reset AS wal_reset, b.stats_reset AS writer_reset
      FROM pg_stat_wal w CROSS JOIN pg_stat_bgwriter b`)
    return row
  }
  const start = await snapshot()
  return async () => {
    const end = await snapshot()
    const delta = {}
    for (const key of Object.keys(end)) {
      if (key.endsWith('_reset')) {
        if (String(start[key]) !== String(end[key])) throw Error('Statistics reset during window')
        continue
      }
      const value = Number(end[key]) - Number(start[key])
      if (!Number.isFinite(value) || value < 0) throw Error('Invalid counter delta for ' + key)
      delta[key] = value
    }
    return { settings, delta }
  }
}
