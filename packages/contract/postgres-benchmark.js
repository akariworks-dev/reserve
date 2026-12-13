import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createPayloadStorage } from '@akariworks/reserve-payload'
import { catalog, query, visits } from './fixtures.js'
import { loopback } from './loopback.js'
import { pg, start } from './payload.js'

if (!pg) throw Error('A disposable RESERVE_TEST_PG database is required')
const payload = await start()
const scope = randomUUID()
const seed = catalog(8)
seed.resources.pop()
seed.services = seed.resources.map((_, i) => ({
  id: 's' + i, durationType: 'fixed', duration: 60, requiredResources: [],
}))
try {
  await createPayloadStorage(payload, { scope }).seed(seed)
  const db = payload.db.pool
  // Historical claims only exercise the interval index. No live slot overlaps.
  await db.query(`INSERT INTO reserve_claims(scope, identity, ref, low, high, body)
    SELECT $1::text, md5($1::text || g::text), g::text,
      1500000000000 + g::bigint * 3600000, 1500003600000 + g::bigint * 3600000,
      jsonb_build_object('id', g::text, 'status', 'confirmed', 'expiresAt', null,
        'lines', jsonb_build_array(jsonb_build_object('resource', 'staff' || (g % 8))))
    FROM generate_series(1,10000) g`, [scope])
  await db.query('ANALYZE reserve_claims')
  await loopback(payload, scope, 'embedded', false, async api => {
    let batch = 0
    const cases = ['day', 'same', 'separate']
    const totals = new Map(cases.map(name => [name, { samples: [], elapsed: 0 }]))
    async function run(name, count, warmup = false) {
      const times = []
      const start = performance.now()
      for (let i = 0; i < count; i += 4) {
        const n = batch++
        await Promise.all([0, 1, 2, 3].map(async k => {
          const worker = (n * 4 + k) % 8
          const at = performance.now()
          if (name === 'day') {
            const slots = await api.availability.search({ ...query, serviceId: 's0' })
            assert.equal(slots.length, 58)
          } else {
            const receipt = await api.bookings.create({ key: n + '-' + k, plan: visits([{
              service: 's' + (name === 'same' ? 0 : worker), resource: 'staff' + worker,
              startTime: new Date(Date.UTC(2033, 0, 1 + n, 10)).toISOString(),
            }]) })
            assert.equal(receipt.status, 'pending')
          }
          times.push(performance.now() - at)
        }))
      }
      if (!warmup) {
        const total = totals.get(name)
        total.elapsed += performance.now() - start
        total.samples.push(...times)
      }
    }
    for (const name of cases) await run(name, 16, true)
    for (const order of [cases, cases.toReversed()]) {
      for (const name of order) await run(name, 80)
    }
    for (const [name, { samples, elapsed }] of totals) {
      samples.sort((a, b) => a - b)
      const q = p => +samples[Math.ceil(p * samples.length) - 1].toFixed(2)
      console.log('RESERVE_PG_HTTP', JSON.stringify({
        name, count: samples.length, concurrency: 4, p50ms: q(.5), p95ms: q(.95),
        rps: +(samples.length * 1000 / elapsed).toFixed(1),
      }))
    }
  })
} finally {
  await payload.destroy()
}
