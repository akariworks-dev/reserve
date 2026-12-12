import { commitTransaction, createPayloadRequest, initTransaction, killTransaction } from 'payload'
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
    const seed = catalog()
    seed.services[0].durationOverride = { min: 30, max: 90 }
    await storage.seed(seed)
    await t.test(layout + ' joins the host transaction', async () => {
      const req = await createPayloadRequest({ payload })
      const bind = () => createPayloadStorage(payload, { scope, layout, req })
      await assert.rejects(bind().services(['visit']), { code: 'transaction_lost' })
      assert.ok(await initTransaction(req))
      const joined = bind()
      const request = { stages: [stage], key: 'checkout' }
      let receipt
      try {
        receipt = await createReservationEngine({ storage: joined, clock, actor: '1' }).bookings.create(request)
        assert.ok(await joined.claim(receipt.id))
        assert.equal((await joined.busy(['staff0'], clock(), Date.parse(stage.startTime) + 1, clock())).length, 1)
        // Simulate a later failure in the host checkout.
      } finally {
        await killTransaction(req)
      }
      await assert.rejects(joined.claim(receipt.id), { code: 'transaction_lost' })
      assert.equal(await storage.claim(receipt.id), undefined)
      assert.equal(await storage.transaction(tx => tx.command('1', request.key)), undefined)
      for (const collection of ['reserve-events', 'reserve-allocations']) {
        assert.equal((await payload.count({ collection, overrideAccess: true, where: { scope: { equals: scope } } })).totalDocs, 0)
      }
      assert.ok(await initTransaction(req))
      await assert.rejects(joined.services(['visit']), { code: 'transaction_lost' })
      const bound = bind()
      const engine = createReservationEngine({
        storage: bound, clock, actor: '1', pendingUntil: 'start', allowDurationOverride: true,
      })
      const committed = await engine.bookings.create({ ...request, stages: [{ ...stage, durationMinutes: 45 }] })
      await commitTransaction(req)
      assert.notEqual(committed.id, receipt.id)
      assert.equal((await storage.claim(committed.id)).lines[0].endTime, '2032-01-05T09:45:00.000Z')
      const at = Date.parse(stage.startTime)
      assert.equal((await storage.busy(['staff0'], at, at + 1, at - 1)).length, 1)
      assert.equal((await storage.busy(['staff0'], at, at + 1, at)).length, 0)
      await createReservationEngine({ storage, clock, actor: '1' }).bookings.cancel({
        id: committed.id, revision: committed.revision, key: 'cleanup',
      })
    })
    if (pg) await t.test(layout + ' shares service locks but blocks edits', async () => {
      const editor = await payload.db.pool.connect()
      try {
        await editor.query('BEGIN')
        await editor.query("SET LOCAL lock_timeout='300ms'")
        await storage.transaction(async tx => {
          await tx.lock(['staff0'], ['other'])
          await editor.query('SELECT id FROM reserve_services WHERE scope=$1 AND ref=$2 FOR SHARE', [scope, 'other'])
          await assert.rejects(editor.query('UPDATE reserve_services SET body=body WHERE scope=$1 AND ref=$2',
            [scope, 'other']), { code: '55P03' })
        })
      } finally {
        await editor.query('ROLLBACK')
        editor.release()
      }
    })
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
    const buy = { id: hold.id, revision: hold.revision, key: 'book', stages: [stage] }
    const booking = await engine.holds.convert(buy)
    assert.deepEqual(await engine.holds.convert(buy), booking)
    const first = await engine.availability.search({ ...query, projection: 'first' })
    assert.equal(first[0].startTime, '2032-01-05T10:00:00.000Z')
    await engine.bookings.cancel({ id: booking.id, revision: booking.revision, key: 'cancel' })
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
  const exact = { serviceId: 'visit', startTime: stage.startTime, resourceIds: ['staff0'] }
  const api = client({ id: 1 })
  assert.deepEqual(await api.availability.check(exact), { available: false, reason: 'slot_taken' })
  await assert.rejects(api.availability.check({ ...exact, durationMinutes: 45 }), { status: 403 })
  await assert.rejects(api.availability.search({ ...query, startTime: stage.startTime }), { status: 400 })
  await assert.rejects(api.bookings.create({ key: 'bad', stages: [stage], holdToken: 'invalid' }), { status: 400 })
  await assert.rejects(client(null).availability.search(query), { status: 403 })
  assert.equal((await client({ id: 1 }).availability.search(query))[0].startTime, '2032-01-05T10:00:00.000Z')
})
