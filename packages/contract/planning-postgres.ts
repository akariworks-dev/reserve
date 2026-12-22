import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { createReserve } from '@akariworks/reserve'
import { importClaims, type HistoricalClaim } from '@akariworks/reserve/admin'
import { type PlanOffer } from '@akariworks/reserve-contracts'
import { type Storage } from '@akariworks/reserve/storage'
import { type QueryWork } from '@akariworks/reserve/worker'
import { createPayloadStorage } from '@akariworks/reserve-payload'
import { createPostgresStorage, installPostgres } from '@akariworks/reserve-postgres'
import { clock, stage } from './fixtures.js'
import { pg, start } from './payload.js'
import { parallel, sharedPool } from './planning-fixture.ts'

assert(pg, 'Set RESERVE_TEST_PG to an isolated local reserve_contract database')
const target = new URL(pg)
assert(['postgres:', 'postgresql:'].includes(target.protocol))
assert.equal(target.hostname, '127.0.0.1')
assert.equal(target.pathname, '/reserve_contract')
assert.equal(target.search, '')

const profile = process.argv[2] === '--profile'
if (profile) assert.equal(process.argv.length, 3, 'Run profiling without a baseline module')
const comparePayload = process.argv[2] === '--payload'
const path = profile ? undefined : process.argv[comparePayload ? 3 : 2]
if (comparePayload) assert(path, 'Pass the baseline Payload adapter entry after --payload')
let previousEngine = createReserve
let previousAdapter = createPayloadStorage
if (path) {
  const baseline = await import(path)
  if (comparePayload) previousAdapter = baseline.createPayloadStorage
  else previousEngine = baseline.createReserve
  assert.equal(typeof (comparePayload ? previousAdapter : previousEngine), 'function')
}

const { rows, seed } = sharedPool(2000)
const claims: HistoricalClaim[] = rows.map((row, i) => ({
  id: 'existing-' + i, status: 'confirmed', actor: 'load',
  lines: [{
    ...row, service: 'visit', guestCount: 1,
    startTime: new Date(row.blockedStart).toISOString(),
    endTime: new Date(row.blockedEnd).toISOString(),
  }],
}))

function quantile(samples: number[], p: number) {
  const sorted = [...samples].sort((a, b) => a - b)
  return +sorted[Math.ceil(p * sorted.length) - 1].toFixed(2)
}

let expected: PlanOffer[] | undefined
let work: QueryWork | undefined
async function measure(layout: string, scope: string, store: Storage, previous = store) {
  const reserve = createReserve({ storage: () => store, clock })
  await reserve.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(seed)
  for (let i = 0; i < claims.length; i += 500) {
    const result = await importClaims(store, {
      claims: claims.slice(i, i + 500), clock, pendingUntil: 'end', dryRun: false,
    })
    assert.equal(result.inserted, 500)
  }

  let busyArgs: Parameters<Storage['busy']> | undefined
  const builds = [{ name: 'current', create: createReserve, reader: store }]
  if (path) builds.unshift({ name: 'baseline', create: previousEngine, reader: previous })
  const jobs = builds.map(({ name, create, reader }) => {
    const reads: string[] = []
    let busyMs = 0
    let query: QueryWork | undefined
    const measured: Storage = {
      ...reader,
      services(ids) { reads.push('services'); return reader.services(ids) },
      resources(ids) { reads.push('resources'); return reader.resources(ids) },
      async busy(...args) {
        reads.push('busy')
        if (profile) busyArgs = args
        const begin = performance.now()
        const entries = await reader.busy(...args)
        busyMs = performance.now() - begin
        assert.equal(entries.length, rows.length)
        return entries
      },
    }
    const api = create({
      clock, storage: () => measured,
      observe(event) { if (event.kind === 'operation') query = event.query },
    }).forRequest({ scope, principal: 'customer' })
    const elapsed: number[] = []
    const busy: number[] = []
    return {
      name, elapsed, busy,
      async run(record: boolean) {
        reads.length = 0
        query = undefined
        const begin = performance.now()
        const offers = await api.availability.findPlans(parallel)
        const ms = performance.now() - begin
        assert.deepEqual(reads, ['services', 'resources', 'busy'])
        assert.equal(offers.length, parallel.limit)
        assert.equal(offers[0].startTime, stage.startTime)
        assert(query)
        expected ??= offers
        work ??= query
        assert.deepEqual(offers, expected)
        assert.deepEqual(query, work)
        if (record) {
          elapsed.push(ms)
          busy.push(busyMs)
        }
      },
    }
  })
  for (let round = -4; round < 40; round++) {
    for (const job of jobs.reverse()) await job.run(round >= 0)
  }
  for (const { name, elapsed, busy } of jobs) {
    console.log('RESERVE_PLANNING', JSON.stringify({
      layout, name, samples: elapsed.length, rows: rows.length, work,
      p50ms: quantile(elapsed, .5), p95ms: quantile(elapsed, .95),
      busyP50ms: quantile(busy, .5), busyP95ms: quantile(busy, .95),
    }))
  }
  return busyArgs
}

const payload = await start()
const pool = new Pool({ connectionString: pg })
try {
  if (!comparePayload && !profile) {
    await installPostgres(pool)
    const scope = randomUUID()
    await measure('native', scope, createPostgresStorage(pool, { scope }))
  }
  for (const layout of ['indexed', 'embedded'] as const) {
    const scope = randomUUID()
    const store = createPayloadStorage(payload, { scope, layout })
    const previous = comparePayload ? previousAdapter(payload, { scope, layout }) : store
    const args = await measure(layout, scope, store, previous)
    if (profile) {
      const { profileReads } = await import('./planning-reads.ts')
      assert(args)
      await profileReads(payload, () => store.busy(...args), layout, rows.length)
    }
  }
} finally {
  await pool.end()
  await payload.destroy()
}
