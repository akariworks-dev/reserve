// Run only after waitlist-integrity.sql has passed on the disposable database.
import assert from 'node:assert/strict'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { Pool } from 'pg'
import { createReserve } from '@akariworks/reserve'
import { createPostgresStorage, installPostgres } from '@akariworks/reserve-postgres'
import { commitTimes, measureAttempt, postgresWindow, sampleWaits, summarize } from './waitlist-diagnostics.ts'
import { catalog, clock, historical, stage, visits } from './fixtures.ts'

const url = new URL(process.env.RESERVE_TEST_PG ?? 'about:blank')
assert(['postgres:', 'postgresql:'].includes(url.protocol) && url.hostname === '127.0.0.1' &&
  url.pathname === '/reserve_contract' && !url.search)
const windows = Number(process.env.RESERVE_WINDOWS ?? 1)
const seconds = Number(process.env.RESERVE_WINDOW_SECONDS ?? 5)
for (const n of [windows, seconds]) assert(Number.isSafeInteger(n) && n > 0)
const application = 'owner-soak-' + process.pid
const pool = new Pool({ connectionString: url.href, application_name: application,
  statement_timeout: 30000, connectionTimeoutMillis: 10000, max: 8 })
// A sampler sharing the worker pool would observe itself and could overwrite
// the last COMMIT before the barrier. Mixed bookings also need a separate pool.
const observer = new Pool({ connectionString: url.href, max: 1, statement_timeout: 10000 })
const trace = process.argv.includes('--commit-timing')
const contenders = trace ? new Pool({ connectionString: url.href, application_name: application,
  max: 2, statement_timeout: 30000, connectionTimeoutMillis: 10000 }) : pool
const config = {
  clock, constraints: { maxActivePerOwner: 3 }, plugins: [{ name: 'clinic-limit', constraints: { maxActivePerOwner: 1 } }],
}
const bind = db => createReserve({ ...config, storage: scope => createPostgresStorage(db, { scope }) })
const host = bind(pool)
const delayMonitor = monitorEventLoopDelay({ resolution: 10 })
const plan = (resource, startTime = stage.startTime) => visits([{ resource, service: 'other', startTime }])

async function cycle(mode, samples, diagnostics) {
  const scope = randomUUID()
  await host.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog())
  const pair = []
  async function run(label, action) {
    const race = label === 'race'
    const attempt = await measureAttempt(label, db => action(bind(db)), race ? contenders : pool, true, race && trace)
    const { total, stages, value, timing } = attempt
    if (race) {
      attempt.outcome = value ? 'created' : 'owner_limit'
      pair.push(attempt)
    }
    if (label === 'quota') attempt.outcome = 'owner_limit'
    if (timing && total > 500) diagnostics.slow.push({ label, outcome: attempt.outcome, timing })
    ;(samples[label] ??= []).push({ total, ...stages })
    return value
  }
  async function book(owner, resource) {
    const api = h => h.forRequest({ scope, principal: owner }).bookings
    const input = { key: 'create-' + owner, plan: plan(resource) }
    const created = await run('create', h => api(h).create(input))
    const moved = await run('reschedule', h => api(h).reschedule({
      id: created.id, revision: created.revision, plan: plan(resource, '2032-01-05T11:00Z'), key: 'move-' + owner,
    }))
    const cancel = { id: moved.id, revision: moved.revision, key: 'cancel-' + owner }
    const result = await run('cancel', h => api(h).cancel(cancel))
    assert.equal(result.status, 'cancelled')
    assert.deepEqual(await run('replay', h => api(h).cancel(cancel)), result)
  }
  async function compete() {
    const owner = 'patient'
    const results = await Promise.all(['staff0', 'staff1'].map(resource =>
      run('race', async h => {
        try {
          return await h.forRequest({ scope, principal: owner }).bookings.create({
            key: resource, plan: plan(resource, '2032-01-05T13:00Z'),
          })
        } catch (error) {
          if (error.code !== 'owner_limit') throw error
          return null
        }
      })))
    assert.equal(results.filter(Boolean).length, 1)
    if (trace) {
      await commitTimes(observer, application, 'race', pair, diagnostics.commits)
      // Preserve the winning transaction even when only the loser was slow.
      const duration = Math.max(...pair.map(a => a.total))
      const attempts = pair.map(({ outcome, timing }) => ({ outcome, timing }))
      if (duration > (diagnostics.longestRace?.duration ?? 0)) diagnostics.longestRace = { duration, attempts }
      if (duration > 500) diagnostics.slowRaces.push(attempts)
    }
    const claims = [{ ...historical(), actor: owner }]
    await run('quota', h => assert.rejects(h.importClaims({
      scope, grants: { importClaims: true }, claims, dryRun: false,
    }), { code: 'owner_limit' }))
  }
  const jobs = []
  if (mode !== 'constraints') jobs.push(book('first', 'staff0'), book('second', 'staff1'))
  if (mode !== 'bookings') jobs.push(compete())
  await Promise.all(jobs)
  const { rows: [counts] } = await pool.query(`
    SELECT count(*)::int AS claims,
      count(*) FILTER (WHERE revision=3 AND body->>'status'='cancelled')::int AS cancelled,
      (SELECT count(*)::int FROM reserve_core.allocations WHERE scope=$1) AS active,
      (SELECT count(*)::int FROM reserve_core.events WHERE scope=$1) AS events,
      (SELECT count(*)::int FROM reserve_core.commands WHERE scope=$1) AS commands
    FROM reserve_core.claims WHERE scope=$1`, [scope])
  const active = Number(mode !== 'bookings')
  const cancelled = mode === 'constraints' ? 0 : 2
  const events = active + cancelled * 3
  assert.deepEqual(counts, { claims: active + cancelled, active, cancelled, events, commands: events })
}

try {
  await installPostgres(pool)
  delayMonitor.enable()
  for (const mode of ['bookings', 'constraints', 'mixed']) {
    for (let window = 1; window <= windows; window++) {
      const finish = await postgresWindow(observer)
      const diagnostics = { slow: [], ...(trace && mode !== 'bookings' && {
        commits: { n: 0, missing: 0 }, slowRaces: [],
      }) }
      delayMonitor.reset()
      const startedAt = Date.now()
      const start = performance.now()
      const samples = {}, waits = {}, maxLockAgeMs = {}
      let pending, failure, cycles = 0
      const timer = setInterval(() => {
        if (!pending && !failure) pending = sampleWaits(observer, application, waits, maxLockAgeMs)
          .catch(error => { failure = error }).finally(() => { pending = undefined })
      }, 25)
      try {
        do {
          const begin = performance.now()
          await cycle(mode, samples, diagnostics)
          cycles++
          if (failure) throw failure
          const delay = Math.min(begin + 2000, start + seconds * 1000) - performance.now()
          if (delay > 0) await sleep(delay)
        } while (performance.now() - start < seconds * 1000)
      } finally {
        clearInterval(timer)
        await pending
      }
      if (failure) throw failure
      console.log(JSON.stringify({ mode, window, cycles, startedAt, ...diagnostics, elapsedMs: performance.now() - start,
        latency: Object.fromEntries(Object.entries(samples).map(([k, v]) => [k, summarize(v, true)])),
        loopP99Ms: delayMonitor.percentile(99) / 1e6, loopMaxMs: delayMonitor.max / 1e6,
        waits, maxLockAgeMs, memory: process.memoryUsage(), postgres: await finish() }))
    }
  }
} finally {
  delayMonitor.disable()
  await Promise.all([pool.end(), observer.end(), trace && contenders.end()])
}
