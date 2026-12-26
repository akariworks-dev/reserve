// Complete lifecycles. Keep interactive command latency separate from the
// time it takes two workers to catch up with the resulting durable queue.
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { createReserve } from '@akariworks/reserve'
import { catalog, clock, stage, visits } from '../../contract/fixtures.ts'
import { connect } from './db.mjs'

const db = await connect()
console.log(JSON.stringify(db.info))
const modes = ['pg', 'prepared', 'mysql']
const consumers = ['mail', 'crm']
const clients = 8
const repeat = process.argv.includes('--repeat')
async function measure(mode, round, count) {
  const storage = db.stores[mode]
  const scope = randomUUID()
  const store = storage(scope)
  const reserve = createReserve({
    clock,
    storage,
    outbox: consumers,
    constraints: { maxActivePerOwner: 1 },
  })
  const seed = catalog(clients)
  seed.resources.at(-1).quantity = clients
  await reserve.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(seed)
  const ids = new Set(),
    deliveries = new Set(),
    times = []
  const start = performance.now()
  await Promise.all(
    Array.from({ length: clients }, async (_, i) => {
      const api = reserve.forRequest({ scope, principal: 'owner' + i })
      const resource = 'staff' + i
      for (let n = 0; n < count / clients; n++) {
        const before = performance.now()
        const key = (action) => action + n
        const time = (hour) => new Date(Date.UTC(2033, 1, n + 1, hour)).toISOString()
        const input = {
          key: key('hold'),
          plan: visits([{ ...stage, resource, startTime: time(10) }]),
        }
        assert.equal((await api.availability.evaluate({ plan: input.plan })).available, true)
        const hold = await api.holds.create(input)
        const id = hold.id
        ids.add(id)
        assert.equal(hold.status, 'held')
        assert.equal(
          (await api.holds.convert({ id, revision: 1, key: key('buy') })).status,
          'pending',
        )
        assert.equal(
          (
            await api.bookings.reschedule({
              id,
              revision: 2,
              key: key('move'),
              startTime: time(12),
            })
          ).revision,
          3,
        )
        assert.equal(
          (await api.bookings.confirm({ id, revision: 3, key: key('confirm') })).status,
          'confirmed',
        )
        const current = await api.bookings.get({ id })
        assert.equal(current.plan.steps[0].startTime, time(12))
        assert.equal(
          (await api.bookings.cancel({ id, revision: 4, key: key('cancel') })).status,
          'cancelled',
        )
        assert.deepEqual(await api.holds.create(input), hold)
        times.push(performance.now() - before)
      }
    }),
  )
  const interactiveMs = performance.now() - start
  assert.equal(ids.size, count)
  assert.deepEqual(
    await store.busy(
      seed.resources.map((r) => r.id),
      clock(),
      Date.UTC(2035, 0),
      clock(),
    ),
    [],
  )
  for (const consumer of consumers) {
    const s = await reserve.outbox.inspectOutbox({ scope, consumer })
    assert.deepEqual([s.pending, s.due, s.blocked], [count * 5, count, count * 4])
  }
  const workers = consumers.map((name) => {
    const revisions = new Map()
    const worker = createReserve({
      storage,
      clock,
      plugins: [
        {
          name: 'test',
          consumers: [
            {
              name,
              deliver(e, { deliveryId }) {
                assert(!deliveries.has(deliveryId))
                assert(ids.has(e.id))
                deliveries.add(deliveryId)
                assert.equal(e.revision, (revisions.get(e.id) ?? 0) + 1)
                revisions.set(e.id, e.revision)
              },
            },
          ],
        },
      ],
    })
    return async () => {
      for (let i = 0; i < 5; i++) {
        const report = await worker.outbox.drainOutbox({ scope, limit: 100 })
        assert.deepEqual(report, { delivered: count, skipped: 0, failures: [] })
      }
      assert.equal(revisions.size, count)
      assert([...revisions.values()].every((r) => r === 5))
    }
  })
  const drain = performance.now()
  await Promise.all(workers.map((run) => run()))
  const workerMs = performance.now() - drain
  for (const consumer of consumers)
    assert.equal((await reserve.outbox.inspectOutbox({ scope, consumer })).pending, 0)
  assert.equal(deliveries.size, 10 * count)
  times.sort((a, b) => a - b)
  const q = (p) => +times[Math.ceil(p * count) - 1].toFixed(2)
  if (round)
    console.log(
      JSON.stringify({
        mode,
        round,
        count,
        clients,
        deliveries: deliveries.size,
        p50: q(0.5),
        p95: q(0.95),
        lifecyclesPerSecond: +((count * 1000) / interactiveMs).toFixed(2),
        deliveriesPerSecond: +((deliveries.size * 1000) / workerMs).toFixed(2),
      }),
    )
}
try {
  for (let round = 0; round <= (repeat ? 12 : 3); round++) {
    for (const mode of modes) await measure(mode, round, round ? 40 : 8)
    modes.push(modes.shift())
    if (repeat && round > 0 && round % 3 === 0) modes.reverse()
  }
} finally {
  await db.close()
}
