// Run on a disposable local PostgreSQL instance. Each round uses an isolated scope.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { Pool } from 'pg'
import { createAdmin } from '@akariworks/reserve/admin'
import { createPostgresStorage, installPostgres, withPostgresTransaction } from '@akariworks/reserve-postgres'
import * as current from '@akariworks/reserve-waitlist'
import { catalog, clock, stage, visits } from './fixtures.ts'

const url = new URL(process.env.RESERVE_TEST_PG ?? 'about:blank')
assert(['postgres:', 'postgresql:'].includes(url.protocol) && url.hostname === '127.0.0.1' &&
  url.pathname === '/reserve_contract' && !url.search, 'Use an isolated local reserve_contract database')
const pool = new Pool({ connectionString: url.href, max: 16 })
const joined = process.argv.includes('--joined')
const baseline = process.env.RESERVE_WAITLIST_BASELINE
const variants = baseline
  ? [['baseline,', await import(pathToFileURL(baseline).href)], ['current,', current]]
  : [['', current]]
const rounds = Number(process.env.RESERVE_WAITLIST_ROUNDS ?? 21)
assert(Number.isSafeInteger(rounds) && rounds > 0)
const cases = {
  exact: { plan: visits([stage]) },
  window: { window: { from: stage.startTime, to: '2032-01-05T09:01Z',
    serviceId: 'visit', resourceIds: ['staff0', 'staff1'] } },
}
const times = new Map()
const concurrent = (n, work) => Promise.all(Array.from({ length: n }, (_, i) => work(i)))
async function measure(round, label, work) {
  const start = performance.now()
  const result = await work()
  if (round >= 0) {
    if (!times.has(label)) times.set(label, [])
    times.get(label).push(performance.now() - start)
  }
  return result
}

async function race(round, kind, choice, count, [prefix, adapter]) {
  const scope = randomUUID()
  const storage = createPostgresStorage(pool, { scope })
  await createAdmin(storage).catalog.apply(catalog())
  const reserve = joined ? { clock, settings: { pendingMs: 120000 } } : { clock }
  const queue = adapter.createWaitlist({ pool, scope, reserve })
  const label = prefix + kind + ',' + count + ','
  const owners = Array.from({ length: count }, (_, i) => queue.forOwner('customer-' + i, i))
  const entries = await concurrent(count, i =>
    measure(round, label + 'join', () => owners[i].join({ ...choice, key: 'join' })))
  const offers = await concurrent(count, i =>
    measure(round, label + 'match', () => queue.match({ ...choice, key: 'offer-' + i })))
  assert.equal(offers.filter(Boolean).length, 1)
  const offer = offers.find(Boolean)
  assert.equal(offer.entryId, entries.at(-1).entryId)
  const accept = key => {
    const input = { key, entryId: offer.entryId, revision: offer.revision }
    if (!joined) return owners.at(-1).accept(input)
    return withPostgresTransaction(pool, tx =>
      adapter.waitlistOwnerInTransaction(tx, { scope, reserve, owner: 'customer-' + (count - 1) }).accept(input))
  }
  const results = await concurrent(count, i =>
    measure(round, label + 'accept', async () => {
      try {
        return await accept('accept-' + i)
      } catch (error) {
        assert.equal(error.code, 'stale_revision')
        return null
      }
    }))
  assert.equal(results.filter(Boolean).length, 1)
  const winner = results.findIndex(Boolean)
  if (joined) assert.equal(results[winner].booking.expiresAt, clock() + reserve.settings.pendingMs)
  await concurrent(count, async () => {
    const replay = await measure(round, label + 'replay', () => accept('accept-' + winner))
    assert.deepEqual(replay, results[winner])
  })
  const { rows: [row] } = await pool.query(`
    SELECT (SELECT count(*)::int FROM reserve_core.claims WHERE scope=$1) AS claims,
      count(*)::int AS events, count(*) FILTER (WHERE status='accepted')::int AS accepted
    FROM reserve_waitlist.outbox WHERE scope=$1`, [scope])
  assert.deepEqual(row, { claims: 1, events: count + 2, accepted: 1 })
}
try {
  await installPostgres(pool)
  await current.installWaitlist(pool)
  for (let round = -2; round < rounds; round++) {
    const order = round % 2 ? variants.toReversed() : variants
    for (const [kind, choice] of Object.entries(cases)) {
      for (const count of [1, 8, 16]) {
        for (const variant of order) await race(round, kind, choice, count, variant)
      }
    }
  }
  console.log((baseline ? 'variant,' : '') + 'preference,clients,operation,samples,p50_ms,p95_ms')
  for (const [label, values] of times) {
    values.sort((a,b) => a - b)
    const percentile = p => values[Math.ceil(values.length * p) - 1].toFixed(2)
    console.log([label, values.length, percentile(.5), percentile(.95)].join(','))
  }
} finally {
  await pool.end()
}
