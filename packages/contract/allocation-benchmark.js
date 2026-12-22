import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createReservationEngine } from '@akariworks/reserve/adapter'
import { createPayloadStorage } from '@akariworks/reserve-payload'
import { catalog, clock, stage } from './fixtures.ts'
import { pg, start } from './payload.ts'

if (!pg) throw Error('A fresh disposable RESERVE_TEST_PG database is required')
const variants = [['current', createPayloadStorage]]
if (process.argv[2]) variants.unshift(['baseline', (await import(process.argv[2])).createPayloadStorage])
const payload = await start()
try {
  for (const count of [1, 4, 12]) {
    const ids = Array.from({ length: count }, (_, i) => 'staff' + i)
    const jobs = []
    for (const [name, create] of variants) {
      const storage = create(payload, { scope: randomUUID(), layout: 'indexed' })
      await storage.seed(catalog(count))
      const { bookings } = createReservationEngine({ storage, clock, actor: 'owner' })
      const plan = { steps: [{ id: 'step', serviceId: 'other', resourceIds: ids, startTime: stage.startTime }] }
      const receipt = await bookings.create({ plan, key: 'create' })
      jobs.push({ name, bookings, storage, receipt, times: [] })
    }
    // Alternate order each round. Each booking moves between two disjoint slots.
    for (let i = 0; i < 48; i++) {
      const startTime = i % 2 ? stage.startTime : '2032-01-05T11:00:00.000Z'
      for (const job of jobs.reverse()) {
        const { id, revision } = job.receipt
        const input = { id, revision, startTime, key: 'move-' + i }
        const begin = performance.now()
        job.receipt = await job.bookings.reschedule(input)
        const elapsed = performance.now() - begin
        if (i >= 8) job.times.push(elapsed)
        assert.equal(job.receipt.revision, revision + 1)
        const from = Date.parse(stage.startTime)
        const rows = await job.storage.busy(ids, from, from + 4 * 3600000, clock())
        assert.equal(rows.length, count)
        assert.deepEqual(rows.map(row => row.resource).sort(), [...ids].sort())
        assert.ok(rows.every(row => row.blockedStart === Date.parse(startTime)))
      }
    }
    for (const { name, times } of jobs) {
      times.sort((a, b) => a - b)
      const q = p => +times[Math.ceil(p * times.length) - 1].toFixed(2)
      console.log('RESERVE_ALLOCATION', JSON.stringify({
        name, count, samples: times.length, p50ms: q(.5), p95ms: q(.95),
      }))
    }
  }
} finally {
  await payload.destroy()
}
