// Alternate variants on one connection. Measure complete commands, including commit.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Client, Pool } from 'pg'
import { createReserve } from '@akariworks/reserve'
import { installPostgres, createPostgresStorage } from '@akariworks/reserve-postgres'
import { catalog, clock, stage, visits } from './fixtures.js'

const connectionString = process.env.RESERVE_TEST_PG
const target = new URL(connectionString)
assert.equal(target.hostname, '127.0.0.1')
assert.equal(target.pathname, '/reserve_contract')
assert.equal(target.search, '')
const variants = [['current', createPostgresStorage]]
if (process.argv[2]) variants.unshift(['baseline', (await import(process.argv[2])).createPostgresStorage])
let calls = 0
class CountingClient extends Client {
  query(...args) {
    calls++
    return super.query(...args)
  }
}
const pool = new Pool({ connectionString, max: 1, Client: CountingClient })
const jobs = []
const rounds = 60
const warmups = 8
try {
  await installPostgres(pool)
  console.log(process.version, (await pool.query('SHOW server_version')).rows[0].server_version)
  for (const count of [0, 1, 4, 16]) {
    const targets = Array.from({ length: count }, (_, i) => 'target-' + i)
    for (const [name, storage] of variants) {
      const scope = randomUUID()
      const reserve = createReserve({ storage: scope => storage(pool, { scope }), clock,
        outbox: count ? targets : undefined })
      await reserve.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog())
      const { bookings } = reserve.forRequest({ scope, principal: 'customer' })
      jobs.push({ name, scope, count, bookings, times: { create: [], cancel: [] } })
    }
  }
  for (let i = 0; i < rounds + warmups; i++) {
    for (const { bookings, times } of jobs) {
      async function measure(action, input) {
        const before = calls
        const start = performance.now()
        const result = await bookings[action](input)
        if (i >= warmups) times[action].push({ ms: performance.now() - start, calls: calls - before })
        return result
      }
      const input = { key: 'create-' + i, plan: visits([stage]) }
      const created = await measure('create', input)
      const cancelled = await measure('cancel', { id: created.id, revision: 1, key: 'cancel-' + i })
      assert.equal(cancelled.status, 'cancelled')
      assert.deepEqual(await bookings.create(input), created)
    }
    jobs.push(jobs.shift())
  }
  console.log('variant,consumers,action,calls,p50_ms,p95_ms')
  for (const { name, scope, count, times } of jobs.sort((a,b) => a.count-b.count || a.name.localeCompare(b.name))) {
    const { rows: [row] } = await pool.query(`
      SELECT count(*)::int AS jobs,
        count(*) FILTER (WHERE body->'job'->>'revision'='1' AND body->'job'->>'dueAt'=$2)::int AS due,
        count(*) FILTER (WHERE body->'job'->>'revision'='2' AND body->'job'->>'dueAt' IS NULL)::int AS blocked,
        (SELECT count(*)::int FROM reserve_core.events WHERE scope=$1) AS events
      FROM reserve_core.deliveries WHERE scope=$1`, [scope, String(clock())])
    const n = rounds + warmups
    assert.deepEqual(row, { jobs: 2*n*count, due: n*count, blocked: n*count, events: 2*n })
    for (const [action, samples] of Object.entries(times)) {
      samples.sort((a,b) => a.ms-b.ms)
      assert.equal(new Set(samples.map(s => s.calls)).size, 1)
      if (name === 'current' && count > 1) {
        const single = jobs.find(job => job.name === name && job.count === 1)
        assert.ok(samples[0].calls <= single.times[action][0].calls, 'extra bulk round trips')
      }
      const q = p => samples[Math.ceil(p * rounds) - 1].ms.toFixed(2)
      console.log([name,count,action,samples[0].calls,q(.5),q(.95)].join(','))
    }
  }
} finally {
  await pool.end()
}
