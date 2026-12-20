import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { Client, Pool } from 'pg'
import { createAdmin } from '@akariworks/reserve/admin'
import { createPostgresStorage, installPostgres } from '@akariworks/reserve-postgres'
import { createSeriesHandler, installSeries } from '@akariworks/reserve-recurrence'
import { createSeriesClient } from '@akariworks/reserve-sdk/series'
import { lockProbe } from './series-lock.ts'
import { catalog, clock, stage, visits } from './fixtures.js'

const connectionString = process.env.RESERVE_TEST_PG
assert(connectionString, 'Set RESERVE_TEST_PG to a disposable local reserve_contract database')
const target = new URL(connectionString)
assert(['postgres:', 'postgresql:'].includes(target.protocol))
assert.equal(target.hostname, '127.0.0.1')
assert.equal(target.pathname, '/reserve_contract')
assert.equal(target.search, '')

const sizes = [1, 10, 100]
const previousProbe = process.env.RESERVE_SERIES_PROBE_BASELINE
const baseline = previousProbe || process.env.RESERVE_SERIES_BASELINE
const locks = process.argv.includes('--locks')
if (previousProbe) assert(locks && !process.env.RESERVE_SERIES_BASELINE,
  'Compare probes with --locks and without a handler baseline')
const variants = [{ name: 'current', handler: createSeriesHandler, openProbe: lockProbe }]
if (baseline) {
  const prior = await import(pathToFileURL(baseline).href)
  const handler = previousProbe ? createSeriesHandler : prior.createSeriesHandler
  assert.equal(typeof handler, 'function')
  if (previousProbe) assert.equal(typeof prior.lockProbe, 'function')
  variants.unshift({ name: 'baseline', handler, openProbe: previousProbe ? prior.lockProbe : lockProbe })
}
const warmups = 2
const rounds = 21
// The client is dedicated to one sequential workload. Count driver calls,
// including transaction control, without logging any statements or parameters.
const probes = new Map()
let probe
let queries = 0
class CountingClient extends Client {
  query(...args) {
    queries++
    const result = super.query(...args)
    if (probe && typeof args[0] === 'string' && args[0].includes('reserve_core.catalog') && args[0].includes('FOR UPDATE')) {
      return result.then(async rows => {
        await probe.afterLock(this)
        return rows
      })
    }
    return result
  }
}
const pool = new Pool({ connectionString, max: 1, Client: CountingClient })
for (const variant of variants) variant.samples = new Map(sizes.map(size => [size, new Map()]))

async function run(count, record, { handler, samples }) {
  const scope = randomUUID()
  const storage = createPostgresStorage(pool, { scope })
  await createAdmin(storage).catalog.apply(catalog())
  const handle = handler({
    resolveContext: () => ({ pool, scope, actor: 'owner', clock, outbox: ['calendar'] }),
  })
  const sdk = createSeriesClient({
    baseURL: 'https://clinic.test/api',
    fetch: (url, init) => handle(new Request(url, init)),
  })
  async function measure(operation, input, label = operation) {
    if (probe) {
      if (!['create', 'reschedule', 'cancel'].includes(label)) return sdk[operation](input)
      const { result, ms } = await probe.measure(scope, () => sdk[operation](input))
      if (record) {
        const results = samples.get(count)
        if (!results.has(label)) results.set(label, [])
        results.get(label).push({ ms })
      }
      return result
    }
    const before = queries
    const start = performance.now()
    const result = await sdk[operation](input)
    const ms = performance.now() - start
    const calls = queries - before
    assert(calls > 0)
    if (record) {
      const results = samples.get(count)
      if (!results.has(label)) results.set(label, [])
      results.get(label).push({ ms, calls })
    }
    return result
  }

  const rule = { first: '2032-01-05', time: '09:00', timeZone: 'UTC', frequency: 'daily', count }
  const input = { rule, plan: visits([stage]) }
  const preview = await measure('preview', input)
  assert(preview.available)
  assert.equal(preview.occurrences.length, count)
  const command = { ...input, key: 'create' }
  const created = await measure('create', command)
  assert.equal(new Set(created.occurrences.map(row => row.receipt.id)).size, count)
  assert.deepEqual(await measure('create', command, 'createReplay'), created)
  const ref = { seriesId: created.seriesId }
  const view = await measure('get', ref)
  assert.deepEqual(view.occurrences.map(row => row.booking.id), created.occurrences.map(row => row.receipt.id))

  const move = await measure('previewMove', { ...ref, shift: { time: '11:00' } })
  assert(move.available)
  assert.equal(move.command.targets.length, count)
  const moved = await measure('reschedule', { ...move.command, key: 'move' })
  assert.equal(moved.occurrences.length, count)
  const cancellation = await measure('previewCancellation', ref)
  assert.equal(cancellation.command.targets.length, count)
  const cancelled = await measure('cancel', { ...cancellation.command, key: 'cancel' })
  assert.equal(cancelled.revision, 3)
  assert.equal(cancelled.occurrences.length, count)
  const final = await sdk.get(ref)
  assert(final.occurrences.every(({ booking }) =>
    booking.status === 'cancelled' && booking.plan.steps[0].startTime.endsWith('T11:00:00.000Z')))

  // A separate series keeps the bulk workload at exactly count eligible visits,
  // even when count is one. Reuse the slots released by the cancellation.
  const second = await sdk.create({ ...input, rule: { ...rule, time: '11:00' }, key: 'second' })
  const edit = await measure('changeOccurrence', {
    seriesId: second.seriesId, index: count - 1, revision: 1, bookingRevision: 1,
    action: 'cancel', key: 'exception',
  })
  assert.equal(edit.receipt.id, second.occurrences.at(-1).receipt.id)
  assert.equal(edit.receipt.status, 'cancelled')
  const { rows } = await pool.query(`
    SELECT (SELECT count(*)::int FROM reserve_core.events WHERE scope=$1) AS events,
           (SELECT count(*)::int FROM reserve_core.deliveries WHERE scope=$1) AS deliveries,
           (SELECT count(*)::int FROM reserve_core.allocations WHERE scope=$1) AS allocations`, [scope])
  assert.deepEqual(rows[0], { events: 4 * count + 1, deliveries: 4 * count + 1, allocations: 2 * (count - 1) })
}

try {
  if (locks) {
    for (const { openProbe } of variants) {
      if (!probes.has(openProbe)) probes.set(openProbe, await openProbe(connectionString))
    }
  }
  await installPostgres(pool)
  await installSeries(pool)
  const { rows } = await pool.query('SHOW server_version')
  console.error(`Node ${process.version}, ${process.platform} ${process.arch}, PostgreSQL ${rows[0].server_version}`)
  for (let round = -warmups; round < rounds; round++) {
    // Alternate first position for each size across rounds on the same connection.
    const order = round % 2 ? variants.toReversed() : variants
    // Rotate the order to balance position and database growth across sizes.
    for (let i = 0; i < sizes.length; i++) {
      const size = sizes[(round + warmups + i) % sizes.length]
      for (const variant of order) {
        probe = probes.get(variant.openProbe)
        await run(size, round >= 0, variant)
      }
    }
    if (round >= 0) console.error(`Completed round ${round + 1}/${rounds}`)
  }
  const header = probe ? 'visits,operation,samples,wait_p50_ms,wait_p95_ms'
    : 'visits,operation,samples,p50_ms,p95_ms,median_query_calls'
  console.log(baseline ? 'variant,' + header : header)
  for (const variant of variants) report(variant)
} finally {
  await Promise.all([...probes.values()].map(p => p.close()))
  await pool.end()
}

function report({ name, samples }) {
  for (const [size, results] of samples) {
    for (const [operation, values] of results) {
      assert.equal(values.length, rounds)
      const percentile = (key, p) => values.map(v => v[key]).sort((a, b) => a - b)[Math.ceil(rounds * p) - 1]
      const row = [size, operation, rounds, percentile('ms', .5).toFixed(2), percentile('ms', .95).toFixed(2)]
      if (!probe) row.push(percentile('calls', .5))
      if (baseline) row.unshift(name)
      console.log(row.join(','))
    }
  }
}
