// Four concurrent clients, one appointment per worker. The four time windows
// touch but never overlap, even in the scenario with just one shared room.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createPayloadStorage } from '@akariworks/reserve-payload'
import { catalog } from './fixtures.js'
import { loopback } from './loopback.js'
import { pg, start } from './payload.js'

if (!pg) throw Error('A fresh disposable RESERVE_TEST_PG database is required')
const payload = await start()
const seed = catalog(4)
const room = seed.resources.pop()
seed.services = seed.services.filter(s => s.id === 'other')
for (let i = 0; i < 4; i++) seed.resources.push({ ...room, id: 'room' + i })
const jobs = []
const operations = ['create', 'reschedule', 'cancel']

async function run(job, warm) {
  const { layout, scope, shared, samples } = job
  await loopback(payload, scope, layout, false, async client => {
    for (let i = 0; i < (warm ? 4 : 10); i++) {
      const day = ++job.day
      let previous
      for (const [index, action] of operations.entries()) {
        const batch = performance.now()
        const receipts = await Promise.all([0, 1, 2, 3].map(async k => {
          const key = [action, day, k].join('-')
          const at = hour => new Date(Date.UTC(2032, 0, day, hour + k)).toISOString()
          const input = previous ? {
            key, id: previous[k].id, revision: previous[k].revision,
            ...(action === 'reschedule' ? { startTime: at(13) } : {}),
          } : {
            key, plan: { steps: [{
              serviceId: 'other', id: 'step', startTime: at(9),
              resourceIds: ['staff' + k, 'room' + (shared ? 0 : k)],
            }] },
          }
          const begin = performance.now()
          const receipt = await client.bookings[action](input)
          if (!warm) samples[action].times.push(performance.now() - begin)
          return receipt
        }))
        if (!warm) samples[action].elapsed += performance.now() - batch
        assert.equal(new Set(receipts.map(r => r.id)).size, 4)
        assert.ok(receipts.every(r => r.status === (action === 'cancel' ? 'cancelled' : 'pending')
          && r.revision === index + 1))
        previous = receipts
      }
    }
  })
}

try {
  for (const layout of ['embedded', 'indexed']) {
    for (const shared of [false, true]) {
      const scope = randomUUID()
      const storage = createPayloadStorage(payload, { scope, layout })
      await storage.syncCatalog(seed)
      const samples = Object.fromEntries(operations.map(action => [action, { times: [], elapsed: 0 }]))
      jobs.push({ scope, layout, shared, samples, day: 0 })
    }
  }
  for (const job of jobs) await run(job, true)
  for (let round = 0; round < 4; round++) {
    for (const job of round % 2 ? jobs.toReversed() : jobs) await run(job, false)
  }
  for (const { scope, layout, shared, day, samples } of jobs) {
    const count = async collection => (await payload.count({
      collection: 'reserve-' + collection, overrideAccess: true, where: { scope: { equals: scope } },
    })).totalDocs
    assert.equal(await count('claims'), day * 4)
    for (const kind of ['events', 'commands']) assert.equal(await count(kind), day * 4 * operations.length)
    assert.equal(await count('allocations'), 0)
    for (const [action, { times, elapsed }] of Object.entries(samples)) {
      times.sort((a, b) => a - b)
      const q = p => +times[Math.ceil(p * times.length) - 1].toFixed(2)
      console.log('RESERVE_WRITES', JSON.stringify({
        layout, shared, action, count: times.length, p50ms: q(.50), p95ms: q(.95), p99ms: q(.99),
        rps: +(times.length * 1000 / elapsed).toFixed(1),
      }))
    }
  }
} finally {
  await payload.destroy()
}
