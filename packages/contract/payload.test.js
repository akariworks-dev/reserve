import test from 'node:test'
import assert from 'node:assert/strict'
import { createReservationEngine } from '@reserve/engine'
import { createPayloadStorage } from '@reserve/payload'
import { createReserveClient } from '@reserve/sdk'
import { catalog, clock, query, stage } from './fixtures.js'
import { pg, start } from './payload.js'

test('Payload 4 ' + (pg ? 'PostgreSQL' : 'SQLite') + ' contracts and SDK routing', async t => {
  const payload = await start()
  t.after(() => payload.destroy())
  for (const [scope, layout] of [['alpha', 'indexed'], ['beta', 'embedded']]) {
    const storage = createPayloadStorage(payload, { scope, serialize: !pg, layout })
    await storage.seed(catalog())
    const wrongLayout = createPayloadStorage(payload, { scope, layout: layout === 'indexed' ? 'embedded' : 'indexed' })
    await assert.rejects(wrongLayout.resources(['staff0']), { code: 'layout_mismatch' })
    const engine = createReservationEngine({ storage, clock, actor: '1' })
    assert.equal((await engine.availability.search(query))[0].startTime, stage.startTime)
    const hours = catalog().resources[0].schedules
    const closed = [{ ...hours[0], exceptions: [{ date: query.range.from }] }]
    assert.equal(await storage.setSchedules('staff0', closed, 0), 1)
    await assert.rejects(storage.setSchedules('staff0', hours, 0), { code: 'stale_schedule' })
    await assert.rejects(engine.bookings.create({ key: 'closed', stages: [stage] }), { code: 'outside_schedule' })
    assert.equal(await storage.setSchedules('staff0', hours, 1), 2)
    // Fail after persisting the claim and receipt. Confirm that neither survives.
    const fault = createReservationEngine({
      storage: {
        ...storage,
        transaction: work => storage.transaction(tx => work({
          ...tx, enqueue: async () => { throw Error('outbox unavailable') },
        })),
      },
      clock, actor: '1',
    })
    await assert.rejects(fault.holds.create({ stages: [stage], key: 'hold' }), /outbox unavailable/)
    assert.equal((await engine.availability.search(query))[0].startTime, stage.startTime)
    const hold = await engine.holds.create({ stages: [stage], key: 'hold' })
    const buy = { ...hold, key: 'book', stages: [stage] }
    const booking = await engine.holds.convert(buy)
    assert.deepEqual(await engine.holds.convert(buy), booking)
    const first = await engine.availability.search({ ...query, projection: 'first' })
    assert.equal(first[0].startTime, '2032-01-05T10:00:00.000Z')
    await engine.bookings.cancel({ ...booking, key: 'cancel' })
    const results = await Promise.allSettled(Array.from({ length: 8 }, (_, i) =>
      engine.bookings.create({ key: 'race' + i, stages: [stage] })))
    for (const r of results) {
      if (r.status === 'rejected' && r.reason?.code !== 'slot_taken') throw r.reason
    }
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1)
    assert.equal(results.filter(r => r.reason?.code === 'slot_taken').length, 7)
  }
  const client = user => createReserveClient({
    fetch: async (url, init) => {
      const endpoint = payload.config.endpoints.find(e => '/api' + e.path === url)
      assert.equal(init.method.toLowerCase(), endpoint.method)
      return endpoint.handler({ payload, user, json: async () => JSON.parse(init.body) })
    },
  })
  await assert.rejects(client(null).availability.search(query), { status: 403 })
  assert.equal((await client({ id: 1 }).availability.search(query))[0].startTime, '2032-01-05T10:00:00.000Z')
})
