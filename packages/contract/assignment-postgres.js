import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { createReserve } from '@akariworks/reserve'
import { createPostgresStorage, installPostgres } from '@akariworks/reserve-postgres'
import { catalog, clock } from './fixtures.js'

const connectionString = process.env.RESERVE_TEST_PG
assert(connectionString, 'Set RESERVE_TEST_PG to a disposable local reserve_contract database')
const target = new URL(connectionString)
assert(['postgres:', 'postgresql:'].includes(target.protocol))
assert.equal(target.hostname, '127.0.0.1')
assert.equal(target.pathname, '/reserve_contract')
assert.equal(target.search, '')
const pool = new Pool({ connectionString, max: 12 })

// Measure the public Storage call, including both catalog queries, row transfer
// and decoding. PostgreSQL lock wait alone would require server-side tracing.
async function fixture(size, mode, clients) {
  const scope = randomUUID()
  const people = Array.from({ length: size }, (_, i) => 'staff' + i)
  const seed = catalog(size)
  seed.services[1].duration = 30
  const store = createPostgresStorage(pool, { scope })
  const pending = new Map()
  const named = mode === 'named'
  const reserve = createReserve({
    clock,
    definitions: [{
      id: 'visits', version: 1,
      steps: [{
        key: 'doctor', serviceId: 'other', resources: { anyOf: people },
        assignment: named ? 'best-fit' : mode,
      }],
    }],
    storage: () => ({
      ...store,
      transaction: run => store.transaction(tx => {
        let sample
        return run({
          ...tx,
          lockCommand(principal, key) {
            sample = pending.get(key)
            return tx.lockCommand(principal, key)
          },
          async lock(...args) {
            const start = performance.now()
            const result = await tx.lock(...args)
            if (sample) {
              assert.equal(args[0].length, named ? 1 : size)
              sample.lock = performance.now() - start
            }
            return result
          },
          async busy(...args) {
            const rows = await tx.busy(...args)
            if (sample) sample.reads++
            return rows
          },
        })
      }),
    }),
  })
  await reserve.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(seed)
  const api = reserve.forRequest({ scope, offering: 'visits', principal: 'tester' })
  const samples = []
  async function visit(day, i) {
    const key = day + '-' + i
    const startTime = new Date(Date.UTC(2032, 0, day, 9, 30 * i)).toISOString()
    const resourceIds = [people[i % size]]
    const input = {
      key,
      ...(!named && { autoAssign: 'doctor' }),
      plan: {
        definition: { id: 'visits', version: 1 },
        steps: [{ id: 'visit', serviceId: 'other', resourceIds, startTime }],
      },
    }
    const sample = { reads: 0 }
    pending.set(key, sample)
    const start = performance.now()
    const receipt = await api.bookings.create(input)
    sample.total = performance.now() - start
    pending.delete(key)
    assert.equal(receipt.status, 'pending')
    assert.equal(sample.reads, 1)
    assert(Number.isFinite(sample.lock))
    if (day > 1) samples.push(sample)
    return receipt.id
  }
  async function run(day) {
    const ids = []
    for (let i = 0; i < 12; i += clients) {
      ids.push(...await Promise.all(Array.from({ length: clients }, (_, j) => visit(day, i + j))))
    }
    assert.equal(new Set(ids).size, 12)
  }
  function report() {
    const quantile = (key, p) => {
      const values = samples.map(s => s[key]).sort((a, b) => a - b)
      return values[Math.ceil(values.length * p) - 1].toFixed(2)
    }
    console.log([size, clients, mode, samples.length, quantile('total', .5),
      quantile('total', .95), quantile('lock', .5), quantile('lock', .95)].join(','))
  }
  return { run, report }
}

try {
  await installPostgres(pool)
  const cases = []
  for (const size of [1, 10, 50, 100]) {
    for (const clients of [1, 12]) {
      for (const mode of ['named', 'round-robin', 'least-loaded', 'best-fit']) {
        cases.push(await fixture(size, mode, clients))
      }
    }
  }
  // Day one warms all paths. Reverse order each day to reduce order effects.
  for (let day = 1; day <= 11; day++) {
    for (const job of day % 2 ? cases : cases.toReversed()) await job.run(day)
  }
  console.log('people,clients,mode,n,total_p50_ms,total_p95_ms,lock_p50_ms,lock_p95_ms')
  for (const job of cases) job.report()
} finally {
  await pool.end()
}
