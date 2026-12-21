import { verifySeriesOccupancy } from './series-occupancy.ts'
import { verifyOutboxRecovery } from './outbox-recovery.ts'
import { storageChecks } from './transaction-lifetime.ts'
import { randomUUID } from 'node:crypto'
import { configureWaitlist, testWaitlist } from './payload-waitlist.js'
import { configureSeries, testSeries } from './payload-series.js'
import { localRequest, transactions } from '../payload/request.js'
import { visits } from './fixtures.js'
import { commitTransaction, initTransaction, killTransaction, ValidationError } from 'payload'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createReservationEngine, createReserve } from '@akariworks/reserve'
import { importClaims } from '@akariworks/reserve'
import { historical } from './fixtures.js'
import { createPayloadStorage, reservationCollections, reservationPlugin } from '@akariworks/reserve-payload'
import { createReserveClient } from '@akariworks/reserve-sdk'
import { catalog, clock, query, stage } from './fixtures.js'
import { payloadTransport } from './payload-transport.ts'
import { pg, start } from './payload.js'
import { loopback } from './loopback.js'
import { testCommandLock } from './command-lock.js'
import { testIntentStorage } from './intent-payload.js'

test('Payload ' + (process.env.PAYLOAD_MAJOR ?? '4') + ' ' + (pg ? 'PostgreSQL' : 'SQLite') + ' contracts and SDK routing', async t => {
  const collectionPrefix = 'calendar-v2'
  assert.throws(() => reservationCollections({ collectionPrefix: '../bad' }), TypeError)
  // Keep the HTTP principal and the seeded indexed catalog in the same fresh scope.
  const alpha = randomUUID()
  const beta = randomUUID()
  const payload = await start([...configureSeries('indexed').collections, ...configureWaitlist('indexed').collections], alpha)
  // libSQL detaches its connection on each transaction. Keep one idle
  // handle alive so GC cannot drop the shared in-memory database between
  // requests. A deferred transaction takes no lock until its first query.
  let anchor
  t.after(async () => {
    try { await anchor?.rollback() } finally { await payload.destroy() }
  })
  if (!pg) anchor = await payload.db.client.transaction('deferred')
  await t.test('a pending session check cannot authorize a replacement transaction', async () => {
    const req = await localRequest(payload)
    await initTransaction(req)
    const id = req.transactionID
    try {
      const { transaction } = transactions(payload, req, false, () => ({}))
      const pending = Promise.withResolvers()
      req.transactionID = pending.promise
      let entered = false
      const result = transaction(async () => { entered = true })
      await Promise.resolve()
      req.transactionID = 'replacement'
      pending.resolve(id)
      await assert.rejects(result, { code: 'transaction_lost', status: 503 })
      assert.equal(entered, false)
      assert.ok(payload.db.sessions[id])
    } finally {
      req.transactionID = id
      await killTransaction(req)
    }
  })
  await t.test('rollback stays with the original session when a hook clears or replaces the ID', async () => {
    const { transaction } = transactions(payload, undefined, false, req => req)
    // SQLite only supports one writer. PostgreSQL keeps a second real session open.
    const other = pg ? await payload.db.beginTransaction() : randomUUID()
    try {
      for (const replacement of [undefined, other]) {
        let original, request
        try {
          const result = transaction(async req => {
            request = req
            original = req.transactionID
            req.transactionID = replacement
            if (!replacement) throw Error('hook failed')
          })
          await assert.rejects(result, replacement ? { code: 'transaction_lost', status: 503 } : /hook failed/)
          assert.equal(payload.db.sessions[original], undefined)
          assert.equal(request.transactionID, replacement)
          if (pg) assert.ok(payload.db.sessions[other])
        } finally {
          if (original && payload.db.sessions[original]) await payload.db.rollbackTransaction(original)
        }
      }
    } finally {
      if (pg && payload.db.sessions[other]) await payload.db.rollbackTransaction(other)
    }
  })
  await t.test('catalog inserts preserve unrelated Payload validation errors', async t => {
    const storage = createPayloadStorage(payload, { scope: randomUUID() })
    const collection = 'reserve-services'
    const hooks = payload.collections[collection].config.hooks
    const original = hooks.beforeChange
    t.after(() => { hooks.beforeChange = original })
    const field = { path: 'identity', message: 'invalid' }
    const constraint = { ...field, tableName: 'reserve_services' }
    for (const data of [
      { collection, errors: [field] },
      { collection, errors: [{ ...constraint, path: 'ref' }] },
      { collection, errors: [constraint, field] },
      { collection: 'other', errors: [constraint] },
    ]) {
      const error = new ValidationError(data)
      hooks.beforeChange = [() => { throw error }]
      await assert.rejects(storage.transaction(tx => tx.insertCatalog('services', catalog().services[0])),
        reason => reason === error)
    }
  })
  await t.test('unfinished writes fail the callback before Payload or the host can commit', async t => {
    const hooks = payload.collections['reserve-events'].config.hooks
    const original = hooks.beforeChange
    t.after(() => { hooks.beforeChange = original })
    for (const joined of [false, true]) {
      const scope = randomUUID()
      const req = joined ? await localRequest(payload) : undefined
      if (req) assert.ok(await initTransaction(req))
      const storage = createPayloadStorage(payload, { scope, req })
      const entered = Promise.withResolvers()
      const release = Promise.withResolvers()
      hooks.beforeChange = [async ({ data }) => {
        entered.resolve()
        await release.promise
        return data
      }]
      const receipt = { id: 'visit', revision: 1, status: 'pending', expiresAt: null }
      let pending, retained
      try {
        const result = storage.transaction(async tx => {
          retained = tx.command
          await tx.record('owner', 'key', { intent: 'create', receipt })
          pending = tx.enqueue({ ...receipt, principal: 'owner', eventId: 'late', action: 'create', occurredAt: clock() })
          await Promise.race([entered.promise, pending])
          setImmediate(release.resolve)
        })
        await assert.rejects(result, { code: 'transaction_lost', status: 503 })
        await assert.rejects(retained('owner', 'key'), { code: 'transaction_lost' })
        if (req) {
          assert.ok(payload.db.sessions[req.transactionID])
          assert.ok(await storage.transaction(tx => tx.command('owner', 'key')))
        }
      } finally {
        release.resolve()
        try {
          await pending
        } finally {
          if (req) await killTransaction(req)
        }
      }
      const reader = createPayloadStorage(payload, { scope })
      await reader.transaction(async tx => {
        assert.equal(await tx.command('owner', 'key'), undefined)
        assert.equal(await tx.event('late'), undefined)
      })
    }
  })
  await t.test('retained journal methods cannot start a new transaction after commit or rollback', async () => {
    const scope = randomUUID()
    const storage = createPayloadStorage(payload, { scope, collectionPrefix, serialize: !pg })
    for (const rollback of [false, true]) {
      let series, waitlist
      const result = storage.seriesTransaction('customer', false, async journal => {
        series = journal
        waitlist = await journal.store.waitlist()
        if (rollback) throw Error('abort')
      })
      if (rollback) await assert.rejects(result, /abort/)
      else await result
      const lost = { code: 'transaction_lost', status: 503 }
      await assert.rejects(series.load('missing', false), lost)
      await assert.rejects(series.load('missing', true), lost)
      await assert.rejects(series.busy(['staff0'], 0, 100, 0, new Set()), lost)
      await assert.rejects(series.saveCreation('late', {}, { seriesId: 'late', revision: 1, occurrences: [] }), lost)
      await assert.rejects(waitlist.one('missing'), lost)
      await assert.rejects(waitlist.insert({ identity: randomUUID(), kind: 'command', body: {} }), lost)
    }
    for (const name of ['series', 'waitlist']) {
      const result = await payload.count({ collection: collectionPrefix + '-' + name,
        overrideAccess: true, where: { scope: { equals: scope } } })
      assert.equal(result.totalDocs, 0)
    }
  })
  await t.test('indexed reads filter expiry at the boundary without hiding rows from hooks', async t => {
    const scope = randomUUID()
    const store = createPayloadStorage(payload, { scope, layout: 'indexed' })
    const seed = catalog()
    for (const resource of seed.resources) resource.quantity = 2
    await store.seed(seed)
    const pending = { ...historical('pending'), status: 'pending' }
    const permanent = historical('permanent')
    await importClaims(store, {
      claims: [pending, permanent], pendingUntil: 'start', clock, dryRun: false,
    })
    const at = Date.parse(stage.startTime)
    const find = t.mock.method(payload, 'find')
    const read = (now, exclude) => store.busy(['staff0'], at, at + 7200000, now, exclude)
    const docs = async () => (await find.mock.calls.at(-1).result).docs.length
    assert.equal((await read(at - 1)).length, 2)
    assert.equal(await docs(), 2)
    const active = await read(at)
    assert.equal(active.length, 1)
    assert.equal(active[0].expiresAt, null)
    assert.equal(await docs(), 1)
    assert.deepEqual(await read(at + 1, permanent.id), [])
    assert.deepEqual(await read(at - 1, new Set([pending.id])), active)

    const { hooks } = payload.collections['reserve-allocations'].config
    const original = hooks.afterRead
    t.after(() => { hooks.afterRead = original })
    let calls = 0
    hooks.afterRead = [({ doc }) => {
      assert.equal(doc.scope, scope)
      assert.equal(doc.resourceRef, 'staff0')
      calls++
      return doc
    }]
    assert.deepEqual(await read(at), active)
    assert.equal(calls, 2)
    assert.equal(await docs(), 2)
  })
  await t.test('indexed writes stop if the request loses its session between inserts', async t => {
    const storage = createPayloadStorage(payload, { scope: randomUUID(), layout: 'indexed' })
    await storage.seed(catalog())
    const api = createReservationEngine({ storage, actor: 'owner', clock })
    const input = { key: 'book', plan: visits([stage]) }
    const create = payload.create.bind(payload)
    let id
    const fault = t.mock.method(payload, 'create', async args => {
      if (args.collection === 'reserve-allocations') assert.fail('insert outside the original transaction')
      const row = await create(args)
      if (args.collection === 'reserve-claims') {
        id = row.ref
        args.req.transactionID = undefined
      }
      return row
    })
    await assert.rejects(api.bookings.create(input), { code: 'transaction_lost', status: 503 })
    fault.mock.restore()
    assert.ok(id)
    assert.equal(await storage.claim(id), undefined)
    const receipt = await api.bookings.create(input)
    assert.ok(await storage.claim(receipt.id))
  })
  await t.test('a replacement host session cannot update a delivery after lookup', async t => {
    const scope = randomUUID()
    const storage = createPayloadStorage(payload, { scope })
    const initial = { status: 'delivered', deliveredAt: clock() }
    await storage.transaction(tx => tx.setDelivery('key', initial))
    const req = await localRequest(payload)
    await initTransaction(req)
    const original = req.transactionID
    try {
      const joined = createPayloadStorage(payload, { scope, req })
      const find = payload.find.bind(payload)
      t.mock.method(payload, 'find', async args => {
        const rows = await find(args)
        if (args.collection === 'reserve-deliveries') req.transactionID = randomUUID()
        return rows
      })
      const update = t.mock.method(payload, 'update', () => assert.fail('update on replacement session'))
      await assert.rejects(joined.transaction(tx => tx.setDelivery('key', initial)),
        { code: 'transaction_lost', status: 503 })
      assert.equal(update.mock.callCount(), 0)
      assert.ok(payload.db.sessions[original])
    } finally {
      req.transactionID = original
      await killTransaction(req)
    }
  })
  await t.test('a failure during indexed allocation replacement rolls back the claim and every allocation', async t => {
    const scope = randomUUID()
    const storage = createPayloadStorage(payload, { scope, layout: 'indexed' })
    await storage.seed(catalog())
    const api = createReservationEngine({ storage, actor: 'owner', clock })
    const booked = await api.bookings.create({ key: 'book', plan: visits([stage]) })
    const before = await storage.claim(booked.id)
    const input = { id: booked.id, revision: booked.revision, key: 'move', startTime: '2032-01-05T11:00:00.000Z' }
    const create = payload.create.bind(payload)
    let inserts = 0
    const fault = t.mock.method(payload, 'create', async args => {
      if (args.collection === 'reserve-allocations' && ++inserts === 2) throw Error('allocation failure')
      return create(args)
    })
    await assert.rejects(api.bookings.reschedule(input), /allocation failure/)
    fault.mock.restore()
    assert.deepEqual(await storage.claim(booked.id), before)
    const start = Date.parse(stage.startTime)
    const busy = () => storage.busy(['staff0', 'pool'], start, start + 1, clock())
    assert.equal((await busy()).length, 2)
    await api.bookings.reschedule(input)
    assert.equal((await busy()).length, 0)
    const moved = Date.parse(input.startTime)
    assert.equal((await storage.busy(['staff0', 'pool'], moved, moved + 1, clock())).length, 2)
  })
  await t.test('indexed deletes check the exact count and isolate identical claim references by scope', async () => {
    const scope = randomUUID()
    const storage = createPayloadStorage(payload, { scope, layout: 'indexed' })
    await storage.seed(catalog())
    const api = createReservationEngine({ storage, actor: 'owner', clock })
    const booked = await api.bookings.create({ key: 'book', plan: visits([stage]) })
    const start = Date.parse(stage.startTime)
    const collection = 'reserve-allocations'
    const extra = scope => payload.create({ collection, overrideAccess: true, data: {
      scope, claimRef: booked.id, resourceRef: 'staff0', low: start, high: start + 60000, units: 1,
    } })
    const other = await extra(randomUUID())
    const duplicate = await extra(scope)
    const input = { id: booked.id, revision: booked.revision, key: 'cancel' }
    await assert.rejects(api.bookings.cancel(input), { code: 'inconsistent_allocations', status: 503 })
    assert.equal((await storage.claim(booked.id)).revision, booked.revision)
    assert.equal((await storage.busy(['staff0', 'pool'], start, start + 1, clock())).length, 3)
    await payload.delete({ collection, id: duplicate.id, overrideAccess: true })
    await api.bookings.cancel(input)
    assert.equal((await payload.findByID({ collection, id: other.id, overrideAccess: true })).scope, other.scope)
  })
  await t.test('custom allocation delete hooks can reject the second delete and roll back both rows', async t => {
    const scope = randomUUID()
    const storage = createPayloadStorage(payload, { scope, layout: 'indexed' })
    await storage.seed(catalog())
    const api = createReservationEngine({ storage, actor: 'owner', clock })
    const booked = await api.bookings.create({ key: 'book', plan: visits([stage]) })
    const hooks = payload.collections['reserve-allocations'].config.hooks
    const original = hooks.beforeDelete
    t.after(() => { hooks.beforeDelete = original })
    let calls = 0
    hooks.beforeDelete = [() => { if (++calls === 2) throw Error('hook failure') }]
    const input = { id: booked.id, revision: booked.revision, key: 'cancel' }
    await assert.rejects(api.bookings.cancel(input), /hook failure/)
    const start = Date.parse(stage.startTime)
    assert.equal((await storage.busy(['staff0', 'pool'], start, start + 1, clock())).length, 2)
    await api.bookings.cancel(input)
    assert.equal(calls, 4)
  })
  for (const [scope, layout] of [[alpha, 'indexed'], [beta, 'embedded']]) {
    await t.test(layout + ' waitlist rollback, conversion and delivery', () => testWaitlist(payload, layout))
    await t.test(layout + ' transactional series and SDK', t => testSeries(payload, layout, t))
    const storage = createPayloadStorage(payload, { scope, serialize: !pg, layout })
    const seed = catalog()
    seed.services[0].durationOverride = { min: 30, max: 90 }
    await storage.seed(seed)
    await t.test(layout + ' occupancy reads preserve full documents for collection and field hooks', async t => {
      const scope = randomUUID()
      const store = createPayloadStorage(payload, { scope, layout })
      await store.seed(catalog())
      const api = createReservationEngine({ storage: store, actor: 'owner', clock })
      const { id } = await api.bookings.create({ key: 'one', plan: visits([stage]) })
      const start = Date.parse(stage.startTime)
      const read = exclude => store.busy(['staff0'], start, start + 1, clock(), exclude)
      const find = t.mock.method(payload, 'find')
      const expected = await read()
      const selection = () => find.mock.calls.at(-1).arguments[0].select
      assert.deepEqual(selection(), layout === 'embedded' ? { body: true } : {
        claimRef: true, resourceRef: true, low: true, high: true, expires: true, units: true,
      })
      assert.equal(expected.length, 1)
      assert.deepEqual(await read(id), [])

      const indexed = layout === 'indexed'
      const { config } = payload.collections[indexed ? 'reserve-allocations' : 'reserve-claims']
      const original = config.hooks.afterRead
      const field = config.flattenedFields.find(f => f.name === 'scope')
      const hooks = field.hooks
      t.after(() => {
        config.hooks.afterRead = original
        field.hooks = hooks
      })
      let calls = 0
      config.hooks.afterRead = [({ doc }) => {
        assert.equal(doc.scope, scope)
        assert.equal(indexed ? doc.claimRef : doc.ref, id)
        calls++
        return doc
      }]
      assert.deepEqual(await read(), expected)
      assert.equal(selection(), undefined)
      assert.equal(calls, 1)
      config.hooks.afterRead = original
      field.hooks = { ...hooks, afterRead: [({ value }) => {
        assert.equal(value, scope)
        calls++
        return value
      }] }
      assert.deepEqual(await read(), expected)
      assert.equal(selection(), undefined)
      assert.equal(calls, 2)
    })
    await t.test(layout + ' outbox rollback, takeover and lost commit response', async () => {
      const scope = randomUUID()
      const open = () => createPayloadStorage(payload, { scope, layout, serialize: !pg })
      await verifyOutboxRecovery(scope, open(), open())
    })
    for (const [name, check] of storageChecks) {
      await t.test(layout + ' ' + name, () =>
        check(createPayloadStorage(payload, { scope: randomUUID(), serialize: !pg, layout })))
    }
    await t.test(layout + ' series occupancy', () => {
      const store = createPayloadStorage(payload, { scope: randomUUID(), layout, serialize: !pg })
      return verifySeriesOccupancy(store, work => store.seriesTransaction('owner', true, work))
    })
    await t.test(layout + ' locks only scoped catalog rows and rejects incompatible layouts', async () => {
      const isolated = createPayloadStorage(payload, { scope: scope + '-isolated', layout })
      const other = catalog()
      other.resources[0].quantity = 9
      other.services[0].duration = 45
      await isolated.seed(other)
      const read = store => store.transaction(tx => tx.lock(['staff0', 'pool'], ['visit']))
      const locked = await read(storage)
      assert.equal(locked.resources.size, 2)
      assert.equal(locked.resources.get('staff0').quantity, 1)
      assert.equal(locked.services.get('visit').duration, 60)
      const second = await read(isolated)
      assert.equal(second.resources.get('staff0').quantity, 9)
      assert.equal(second.services.get('visit').duration, 45)
      const mismatch = createPayloadStorage(payload, { scope, layout: layout === 'indexed' ? 'embedded' : 'indexed' })
      await assert.rejects(read(mismatch), { code: 'layout_mismatch' })
      await assert.rejects(storage.transaction(tx => tx.lock(['staff0', 'missing'], ['visit'])), {
        code: 'unknown_resource_or_service',
      })
    })
    if (pg) await testCommandLock(t, payload, layout)
    await t.test(layout + ' stores and moves independent steps and protects capacity', () => testIntentStorage(payload, layout))
    await assert.rejects(storage.setSchedules('staff0', [null], 0), { code: 'invalid_schedule' })
    await t.test(layout + ' independent collection names, catalog sync and historical import', async () => {
      const modern = createPayloadStorage(payload, { scope, layout, collectionPrefix, serialize: !pg })
      const patch = catalog()
      assert.deepEqual(await modern.syncCatalog(patch), { created: 5, updated: 0, unchanged: 0 })
      assert.equal((await modern.syncCatalog(patch)).unchanged, 5)
      const hours = patch.resources[0].schedules
      const changed = [{ ...hours[0], exceptions: [{ date: '2032-01-06' }] }]
      await modern.setSchedules('staff0', changed, 0)
      patch.services[0].duration = 45
      patch.resources[0].quantity = 2
      assert.equal((await modern.syncCatalog(patch)).updated, 2)
      const resource = (await modern.resources(['staff0'])).get('staff0')
      assert.equal(resource.quantity, 2)
      assert.deepEqual(resource.schedules, changed)
      assert.equal(resource.scheduleRevision, 1)
      assert.equal((await storage.services(['visit'])).get('visit').duration, 60)
      const api = createReservationEngine({ storage: modern, clock, actor: 'owner' })
      assert.equal((await api.availability.search(query))[0].endTime, '2032-01-05T09:45:00.000Z')
      const stale = structuredClone(patch)
      stale.resources[0].quantity = 4
      stale.services[0].catalogRevision = 1
      await assert.rejects(modern.syncCatalog(stale), { code: 'stale_catalog' })
      assert.equal((await modern.resources(['staff0'])).get('staff0').quantity, 2)
      const batch = { claims: [historical()], clock, pendingUntil: 'start' }
      assert.equal((await importClaims(modern, batch)).planned, 1)
      assert.equal(await modern.claim('old'), undefined)
      const apply = { ...batch, dryRun: false }
      assert.equal((await importClaims(modern, apply)).inserted, 1)
      assert.equal((await importClaims(modern, apply)).unchanged, 1)
      assert.equal((await modern.claim('old')).lines[0].endTime, '2032-01-05T09:30:00.000Z')
      assert.equal((await payload.count({ collection: collectionPrefix + '-events', overrideAccess: true,
        where: { scope: { equals: scope } } })).totalDocs, 0)
      await assert.rejects(api.bookings.create({ key: 'conflict', plan: visits([stage]) }), { code: 'slot_taken' })
      const cancelled = await api.bookings.cancel({ id: 'old', revision: 1, key: 'cancel-old' })
      assert.equal(cancelled.status, 'cancelled')
      await assert.rejects(importClaims(modern, apply), { code: 'import_mismatch' })
      const receipt = await api.bookings.create({ key: 'after', plan: visits([stage]) })
      assert.equal(receipt.status, 'pending')
      patch.services[0].active = false
      await modern.syncCatalog(patch)
      await assert.rejects(api.availability.search(query), { code: 'service_unavailable' })
      assert.equal((await modern.claim(receipt.id)).status, 'pending')
    })
    await t.test(layout + ' joins the host transaction', async () => {
      const req = await localRequest(payload)
      const bind = () => createPayloadStorage(payload, { scope, layout, req })
      await assert.rejects(bind().services(['visit']), { code: 'transaction_lost' })
      assert.ok(await initTransaction(req))
      const joined = bind()
      const host = createReserve({ storage: () => storage, clock })
      const checkout = host.inTransaction({
        storage(requested) {
          assert.equal(requested, scope)
          return joined
        },
      }).forRequest({ scope, principal: '1' })
      const request = { plan: visits([stage]), key: 'checkout' }
      let receipt
      try {
        receipt = await checkout.bookings.create(request)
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
      await assert.rejects(checkout.bookings.create(request), { code: 'transaction_lost' })
      const bound = bind()
      const engine = createReservationEngine({
        storage: bound, clock, actor: '1', pendingUntil: 'start', allowDurationOverride: true,
      })
      const committed = await engine.bookings.create({ ...request, plan: visits([{ ...stage, durationMinutes: 45 }]) })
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
    await assert.rejects(engine.bookings.create({ key: 'closed', plan: visits([stage]) }), { code: 'outside_schedule' })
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
    await assert.rejects(fault.holds.create({ plan: visits([stage]), key: 'hold' }), /outbox unavailable/)
    assert.equal((await engine.availability.search(query))[0].startTime, stage.startTime)
    const hold = await engine.holds.create({ plan: visits([stage]), key: 'hold' })
    const buy = { id: hold.id, revision: hold.revision, key: 'book', plan: visits([stage]) }
    const booking = await engine.holds.convert(buy)
    assert.deepEqual(await engine.holds.convert(buy), booking)
    const first = await engine.availability.search({ ...query, projection: 'first' })
    assert.equal(first[0].startTime, '2032-01-05T10:00:00.000Z')
    await engine.bookings.cancel({ id: booking.id, revision: booking.revision, key: 'cancel' })
    const results = await Promise.allSettled(Array.from({ length: 8 }, (_, i) =>
      engine.bookings.create({ key: 'race' + i, plan: visits([stage]) })))
    for (const r of results) {
      if (r.status === 'rejected' && r.reason?.code !== 'slot_taken') throw r.reason
    }
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1)
    assert.equal(results.filter(r => r.reason?.code === 'slot_taken').length, 7)
  }
  await t.test('HTTP checkout retries and current state use the same plan', async () => {
    const scope = randomUUID()
    await createPayloadStorage(payload, { scope, serialize: !pg }).syncCatalog(catalog())
    await loopback(payload, scope, 'embedded', !pg, async api => {
      const [offer, next] = await api.availability.findPlans({ range: query.range, projection: 'starts', limit: 2, steps: [
        { id: 'visit', serviceId: 'visit', resources: query.resources },
        { id: 'scan', serviceId: 'other', resources: { anyOf: ['staff1'] }, after: 'visit', maxGapMinutes: 0 },
      ] })
      assert.ok(offer.startTime < next.startTime)
      assert.equal(offer.plan.steps.length, 2)
      assert.deepEqual(await api.availability.evaluate({ plan: offer.plan }), { available: true })
      const held = await api.holds.create({ plan: offer.plan, key: 'hold' })
      const input = { id: held.id, revision: held.revision, key: 'buy' }
      const receipt = await api.holds.convert(input)
      await api.bookings.confirm({ id: receipt.id, revision: receipt.revision, key: 'confirm' })
      assert.deepEqual(await api.holds.convert(input), receipt)
      const current = await api.bookings.get({ id: receipt.id })
      assert.equal(current.status, 'confirmed')
      assert.deepEqual(current.plan, offer.plan)
      assert.equal(current.revision, receipt.revision + 1)
    })
  })
  await t.test('SDK delegates a single step and converts the stored hold without replacing its assignee', async () => {
    const scope = randomUUID()
    const storage = createPayloadStorage(payload, { scope, serialize: !pg })
    await storage.syncCatalog(catalog())
    const configure = options => reservationPlugin({
      ...options,
      definitions: [{ id: 'appointment', version: 1, steps: [
        { key: 'doctor', serviceId: 'other', resources: query.resources, assignment: 'least-loaded' },
      ] }],
      authorize: () => ({ scope, principal: 'customer', offering: 'appointment' }),
    })
    await loopback(payload, scope, 'embedded', !pg, async api => {
      const [offer] = await api.availability.findPlans({ range: query.range, limit: 1 })
      const input = { plan: offer.plan, autoAssign: 'doctor', key: 'first' }
      await api.bookings.create(input)
      await assert.rejects(api.holds.create({ plan: offer.plan, key: 'named' }), { code: 'slot_taken' })
      const hold = await api.holds.create({ ...input, key: 'second' })
      const booking = await api.holds.convert({ id: hold.id, revision: hold.revision, key: 'buy' })
      const saved = await api.bookings.get({ id: booking.id })
      assert.deepEqual(saved.plan.steps[0].resourceIds, ['staff1'])
      assert.equal(saved.plan.steps[0].startTime, offer.startTime)
    }, configure)
  })
  await t.test('best-fit keeps the overlapping time free through SDK and Payload', async () => {
    const scope = randomUUID()
    const storage = createPayloadStorage(payload, { scope, serialize: !pg })
    await storage.syncCatalog(catalog())
    const configure = options => reservationPlugin({
      ...options,
      definitions: [{ id: 'appointment', version: 1, steps: [
        { key: 'doctor', serviceId: 'other', resources: query.resources, assignment: 'best-fit' },
      ] }],
      authorize: () => ({ scope, principal: 'customer', offering: 'appointment' }),
    })
    await loopback(payload, scope, 'embedded', !pg, async api => {
      const offers = await api.availability.findPlans({ range: query.range, projection: 'starts', limit: 5 })
      for (const [i, expected] of [[0,'staff0'],[4,'staff0'],[2,'staff1']]) {
        const {id} = await api.bookings.create({ plan: offers[i].plan, key: 'visit'+i, autoAssign: 'doctor' })
        const {plan} = await api.bookings.get({id})
        assert.deepEqual(plan.steps[0].resourceIds,[expected])
        assert.equal(plan.steps[0].startTime, offers[i].startTime)
      }
    }, configure)
  })
  await t.test('server offering is enforced through the SDK even without a prior search', async () => {
    const scope = randomUUID()
    const storage = createPayloadStorage(payload, { scope, serialize: !pg })
    await storage.syncCatalog(catalog())
    const definition = {
      id: 'checkup', version: 3, steps: [
        {key: 'visit', serviceId: 'visit', resources: {anyOf: ['staff0']}},
        {key: 'scan', serviceId: 'other', resources: {allOf: ['staff1']}, maxGapMinutes: 15},
      ],
    }
    const observed = []
    const configure = options => reservationPlugin({
      ...options, definitions: [definition], outbox: ['crm'],
      observe: event => observed.push([event.operation, event.outcome, event.reason]),
      authorize: () => ({scope, principal:'customer',offering:definition.id}),
    })
    await loopback(payload, scope, 'embedded', !pg, async api => {
      const bad = visits([stage, {...stage, resource:'staff1',service:'other', startTime:'2032-01-05T13:00Z'}])
      await assert.rejects(api.holds.create({key:'bad',plan:bad}),{code:'definition_mismatch',status:409})
      await assert.rejects(api.bookings.create({key:'bad',plan:visits([stage])}),{code:'definition_mismatch'})
      const [offer] = await api.availability.findPlans({range:query.range})
      assert.deepEqual(offer.plan.definition,{id:'checkup',version:3})
      const {id,revision} = await api.bookings.create({key:'good',plan:offer.plan})
      await assert.rejects(api.bookings.reschedule({id,revision,key:'move',plan:bad}),{code:'definition_mismatch'})
      assert.deepEqual((await api.bookings.get({id})).plan,offer.plan)
    },configure)
    assert.deepEqual(observed, [
      ['holds.create','denied','definition_mismatch'],
      ['bookings.create','denied','definition_mismatch'],
      ['availability.findPlans','success',undefined],
      ['bookings.create','success',undefined],
      ['bookings.reschedule','denied','definition_mismatch'],
      ['bookings.get','success',undefined],
    ])
    const sent = []
    const worker = createReserve({ storage: () => storage, plugins: [
      {name:'notification',consumers:[{name:'crm',deliver(event){sent.push(event.action)}}]},
    ] })
    const inspect = {scope, consumer:'crm'}
    assert.equal((await worker.inspectOutbox(inspect)).due,1)
    const separate = createReserve({
      storage: scope => createPayloadStorage(payload, { scope, collectionPrefix, serialize: !pg }),
    })
    assert.equal((await separate.inspectOutbox(inspect)).pending,0)
    assert.equal((await separate.inspectOutbox({...inspect,scope:'other'})).pending,0)
    assert.deepEqual(await worker.drainOutbox({scope}),{delivered:1,skipped:0,failures:[]})
    assert.equal((await worker.inspectOutbox(inspect)).pending,0)
    assert.deepEqual(sent,['create'])
  })
  const client = user => createReserveClient(payloadTransport(payload, payload.config.endpoints, user))
  const exact = { serviceId: 'visit', startTime: stage.startTime, resourceIds: ['staff0'] }
  await t.test('routes keep the original transaction across JSON parsing and authorization', async () => {
    const req = await localRequest(payload)
    async function replaceSession() {
      await killTransaction(req)
      await initTransaction(req)
      return req.user
    }
    const routes = configureSeries('indexed').endpoints.concat(configureWaitlist('indexed', replaceSession).endpoints)
    const rule = { first: '2032-01-05', time: '09:00', timeZone: 'UTC', frequency: 'daily', count: 2 }
    const window = { from: '2032-01-05T09:00Z', to: '2032-01-05T11:00Z', serviceId: 'visit', resourceIds: ['staff0'] }
    req.user = { scope: alpha, principal: 'customer' }
    req.headers = new Headers({ 'content-type': 'application/json' })
    await initTransaction(req)
    try {
      // A pending host ID resolving to the same session is still valid.
      const id = req.transactionID
      req.transactionID = Promise.resolve(id)
      req.json = async () => {
        req.transactionID = id
        return query
      }
      req.user.id = 1
      const search = payload.config.endpoints.find(route => route.path === '/reserve/availability/search')
      assert.equal((await search.handler(req)).status, 200)
      for (const [path, body] of [
        ['availability/search', query],
        ['series/preview', { rule, plan: visits([stage]) }],
        ['waitlist/join', { key: 'swapped', window }],
      ]) {
        const route = routes.find(route => route.path === '/reserve/' + path)
        req.json = async () => {
          if (path !== 'waitlist/join') await replaceSession()
          return body
        }
        await assert.rejects(route.handler(req), { code: 'transaction_lost', status: 503 })
        assert.ok(payload.db.sessions[req.transactionID])
      }
    } finally {
      await killTransaction(req)
    }
  })
  const api = client({ id: 1 })
  assert.deepEqual(await api.availability.check(exact), { available: false, reason: 'slot_taken' })
  await assert.rejects(api.availability.check({ ...exact, durationMinutes: 45 }), { status: 403 })
  await assert.rejects(api.availability.search({ ...query, startTime: stage.startTime }), { status: 400 })
  await assert.rejects(api.bookings.create({ key: 'bad', plan: visits([stage]), holdToken: 'invalid' }), { status: 400 })
  await assert.rejects(client(null).availability.search(query), { status: 403 })
  assert.equal((await client({ id: 1 }).availability.search(query))[0].startTime, '2032-01-05T10:00:00.000Z')
  const [offer] = await api.availability.search({ ...query, projection: 'first' })
  assert.deepEqual(await api.availability.evaluate({ plan: offer.plan }), { available: true })
  await assert.rejects(api.availability.evaluate({ plan: offer.plan, scope: beta }), { status: 400 })
  const held = await api.holds.create({ key: 'sdk-hold', plan: { steps: [{
    id: 'sdk', serviceId: 'visit', resourceIds: ['staff1'], startTime: '2032-01-05T12:00Z',
  }] } })
  const visit = await api.holds.convert({ key: 'sdk-buy', id: held.id, revision: held.revision })
  const move = { id: visit.id, revision: visit.revision, startTime: '2032-01-05T13:00Z' }
  assert.equal((await api.bookings.previewReschedule(move)).plan.steps[0].id, 'sdk')
  await assert.rejects(client({ id: 2 }).bookings.previewReschedule(move), { status: 404 })
  const moved = await api.bookings.reschedule({ ...move, key: 'sdk-move' })
  const view = await api.bookings.get({ id: visit.id })
  assert.deepEqual(Object.keys(view).sort(), ['expiresAt', 'id', 'plan', 'revision', 'status'])
  assert.equal(view.revision, moved.revision)
  assert.deepEqual(view.plan.steps[0].resourceIds, ['staff1'])
  await assert.rejects(client({ id: 2 }).bookings.get({ id: visit.id }), { status: 404 })
})

test('Payload routes reject missing or failing JSON readers before storage access', async () => {
  const handlers = [
    [reservationPlugin({ authorize: () => null })({}).endpoints[0], 'invalid_input'],
    [configureSeries('indexed').endpoints.find(route => route.path.endsWith('/series/create')), 'invalid_json'],
    [configureWaitlist('indexed').endpoints.find(route => route.path.endsWith('/waitlist/join')), 'invalid_json'],
  ]
  for (const [{ handler }, code] of handlers) {
    for (const json of [undefined, () => { throw new SyntaxError() }, async () => { throw new SyntaxError() }]) {
      const req = {
        json, headers: new Headers({ 'content-type': 'application/json' }),
        user: { scope: 'clinic', principal: 'customer' }, payload: { logger: { error() {} } },
      }
      const response = await handler(req)
      assert.equal(response.status, 400)
      assert.deepEqual(await response.json(), { error: code })
      await assert.rejects(handler({ ...req, transactionID: 1 }), { code, status: 400 })
    }
  }
})
