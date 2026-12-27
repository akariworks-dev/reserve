import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, readFileSync, writeSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { buildConfig, getPayload } from 'payload'
import { postgresAdapter } from '@payloadcms/db-postgres'
import { reservationCollections } from '@akariworks/reserve-payload'
import { waitlistPlugin } from '@akariworks/reserve-payload/waitlist'
import { blocks, config as reserve, execute, layout, prepare, verify } from './workload.mjs'
import { localDatabase, send, warmPool } from './pg-benchmark.mjs'
import { postgresWindow } from './waitlist-diagnostics.ts'
import { workers, plan, poolSizes } from './plan.mjs'
import { instrument, now } from './measure.mjs'
import { checkBothOrders } from './race.mjs'
import { waitForLock } from './postgres-lock.ts'

const file = (path) => (existsSync(path) ? readFileSync(path, 'utf8').trim() : null)
const version = (name) => JSON.parse(file('node_modules/' + name + '/package.json')).version
const emit = (data) => writeSync(1, 'PILOT ' + JSON.stringify(data) + '\n')
const size = process.env.PILOT_POOL === 'compare' ? 'compare' : Number(process.env.PILOT_POOL)
const sizes = size === 'compare' ? poolSizes : [size]
const rounds = Number(process.argv[2])
const secret = process.env.PILOT_SECRET ?? randomUUID()
const application = process.send ? 'pilot-worker' : 'pilot-setup'
assert(sizes.every((n) => poolSizes.includes(n)))
assert(Number.isInteger(rounds) && rounds >= 1 && rounds <= 128)
assert.equal(localDatabase(), 'postgres://postgres:local@127.0.0.1:5432/reserve_contract')
async function open(max) {
  const config = await buildConfig({
    secret,
    collections: [
      { slug: 'users', auth: true, fields: [] },
      structuredClone(blocks),
      ...reservationCollections(layout),
    ],
    typescript: { autoGenerate: false },
    telemetry: false,
    db: postgresAdapter({
      pool: {
        connectionString: localDatabase(),
        max,
        idleTimeoutMillis: 0,
        application_name: application,
        connectionTimeoutMillis: 35000,
        statement_timeout: 45000,
      },
      push: !process.send,
    }),
    plugins: [waitlistPlugin({ ...layout, reserve, authorizeWaitlist: () => null })],
  })
  const payload = await getPayload({ config, key: 'pilot-' + max })
  for (const name of ['claims', 'commands', 'allocations', 'services', 'waitlist']) {
    const { config } = payload.collections['pilot-' + name]
    assert(config.versions && config.lockDocuments !== false && config.admin.hidden)
  }

  return payload
}

async function close(payload) {
  const pool = payload.db.pool
  await payload.destroy()
  if (!pool.ending) await pool.end()
}

async function calibrate(pool) {
  const [a, b] = await Promise.all([pool.connect(), pool.connect()])
  try {
    await a.query('BEGIN')
    await a.query('SELECT pg_advisory_xact_lock(8373)')
    const pending = b.query('/*pilot:check:journal*/ SELECT pg_advisory_xact_lock(8373)')
    await waitForLock(a, pending, {
      waiter: b.processID,
      operation: 'log calibration',
      advisory: true,
    })
    await a.query('SELECT pg_sleep(0.04)')
    await a.query('COMMIT')
    await pending
  } finally {
    a.release()
    b.release()
  }
}

async function settings(pool) {
  const {
    rows: [db],
  } = await pool.query(`
    SELECT current_setting('server_version') AS version, current_setting('fsync') AS fsync,
      current_setting('synchronous_commit') AS sync, current_setting('full_page_writes') AS full_page,
      current_setting('wal_level') AS wal, current_setting('log_lock_waits') AS locklog,
      current_setting('deadlock_timeout') AS threshold, current_setting('shared_buffers') AS buffers,
      current_setting('max_connections') AS connections`)
  for (const k of ['fsync', 'sync', 'full_page', 'locklog']) assert.equal(db[k], 'on')
  assert.equal(db.threshold, '10ms')
  return db
}

async function main() {
  const payload = await open(4)
  const pool = payload.db.pool
  const children = []
  let seq = 0
  try {
    const db = await settings(pool)
    await calibrate(pool)
    const cms = version('payload'),
      pg = version('pg'),
      baseline = version('@akariworks/reserve-payload')
    assert.equal(baseline, '2.0.0-rc.5')
    for (let i = 0; i < workers; i++) {
      children.push(
        fork(new URL(import.meta.url), [String(rounds)], {
          env: { ...process.env, PILOT_SECRET: secret },
        }),
      )
    }
    const pids = await Promise.all(children.map((c) => send(c, { warm: true })))
    assert.equal(new Set(pids).size, workers)
    const {
      rows: [{ sessions }],
    } = await pool.query(`
      SELECT count(*)::int AS sessions FROM pg_stat_activity WHERE application_name='pilot-worker'`)
    assert.equal(sessions, workers * sizes.reduce((n, value) => n + value, 0))
    emit({
      type: 'meta',
      db,
      baseline,
      cms,
      pg,
      node: process.version,
      commit: file('COMMIT'),
      arch: process.arch,
      cpu: availableParallelism(),
      cpuQuota: file('/sys/fs/cgroup/cpu.max'),
      memory: file('/sys/fs/cgroup/memory.max'),
      workers,
      size,
      rounds,
      sessions,
      start: new Date().toISOString(),
    })
    const wal = await postgresWindow(pool)
    for (let round = rounds === 1 ? 0 : -1; round < rounds; round++) {
      for (const variant of plan(size, round)) {
        const task = { seq: ++seq, scope: randomUUID(), ...variant }
        try {
          const entries = await prepare(payload, task)
          const started = now()
          const parts = await Promise.all(
            children.map((child, worker) => send(child, { ...task, started, worker })),
          )
          const elapsed = now() - started
          const rows = parts.flatMap((part) => part.rows)
          const cpuMs = parts.reduce((ms, part) => ms + part.cpuMs, 0)
          const counts = await verify(payload, task, entries, rows)
          emit({ type: 'wave', seq, ...variant, round, elapsed, cpuMs, counts, rows })
        } catch (error) {
          console.error('Failed at', { seq, ...variant, round })
          throw error
        }
      }
      await Promise.all(children.map((child) => send(child, { flush: true })))
      await warmPool(pool, 4, 'SELECT pg_stat_force_next_flush()')
      console.error(round < 0 ? 'Warmup verified' : 'Verified round ' + (round + 1) + '/' + rounds)
    }
    const counters = await wal()
    const controls = await checkBothOrders(payload)
    console.error('Verified both winners and both adapter assignments')
    const {
      rows: [state],
    } = await pool.query(`
      SELECT deadlocks::int, pg_database_size(current_database())::float8 AS bytes,
        (SELECT count(*)::int FROM pg_stat_activity WHERE application_name='pilot-worker' AND state <> 'idle') AS active
      FROM pg_stat_database WHERE datname=current_database()`)
    assert.equal(state.deadlocks, 0)
    assert.equal(state.active, 0)
    emit({ type: 'end', seq, ...state, wal: counters, controls, finish: new Date().toISOString() })
  } finally {
    await Promise.all(
      children.map(async (child) => {
        if (!child.connected) return
        const done = once(child, 'exit')
        child.disconnect()
        await done
      }),
    )
    await close(payload)
  }
}

async function worker() {
  // Independent warm pools avoid resizing live clients or timing connection
  // setup. Only one pool in each worker receives requests in a given batch.
  const hosts = new Map()
  for (const max of sizes) {
    const payload = await open(max)
    assert(![...hosts.values()].some((p) => p.db.pool === payload.db.pool))
    instrument(payload.db.pool)
    await warmPool(payload.db.pool, max, 'SELECT 1')
    hosts.set(max, payload)
  }
  async function run(task) {
    if (task.flush) {
      for (const [max, payload] of hosts)
        await warmPool(payload.db.pool, max, 'SELECT pg_stat_force_next_flush()')
    }
    if (task.warm || task.flush) return process.pid
    const payload = hosts.get(task.size)
    const origin = process.cpuUsage()
    const rows = await execute(payload, task)
    const used = process.cpuUsage(origin)
    for (const [max, host] of hosts) assert.equal(host.db.pool.idleCount, max)
    return { rows, cpuMs: (used.user + used.system) / 1000 }
  }
  process.on('disconnect', () => Promise.all([...hosts.values()].map(close)))
  process.on('message', async (task) => {
    try {
      const results = await run(task)
      if (process.connected) process.send({ results })
    } catch (error) {
      if (process.connected) process.send({ error: error.stack })
    }
  })
}
if (process.send) await worker()
else await main()
