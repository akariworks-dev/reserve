import { postgresContext, installSeries } from '../recurrence/recurrence-postgres.js'
import { verifyOwnerQuotas } from './postgres-owner.js'
import { verifyDayLocks } from './postgres-days.js'
import { verifySeriesOccupancy } from './series-occupancy.ts'
import { verifyPostgresBoundary } from './postgres-boundary.ts'
import { verifyOutboxRecovery } from './outbox-recovery.ts'
import { raceSharedPool } from './planning-race.ts'
import { storageChecks } from './transaction-lifetime.ts'
import { installTestPostgres } from './postgres-setup.ts'
import { testPostgresFaults } from './postgres-faults.ts'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { waitForLock } from './postgres-lock.ts'
import { Pool } from 'pg'
import { createReserve } from '@akariworks/reserve'
import { createReserveFactory } from '@akariworks/reserve/adapter'
import { createPostgresStorage, withPostgresTransaction } from '@akariworks/reserve-postgres'
import { importPayload3Export } from '../examples/payload3-import.js'
import { catalog, clock, historical, query, stage, visits } from './fixtures.ts'

const url = process.env.RESERVE_TEST_PG
test('native PostgreSQL rejects invalid scopes before querying the pool', () => {
  for (const scope of ['', 'a\0b', 'x'.repeat(129), 'a\ud800', '\udfff'])
    assert.throws(() => createPostgresStorage({}, { scope }), { name: 'TypeError', message: 'Invalid scope' })
})

test('native PostgreSQL with independent sessions', { skip: !url && 'set RESERVE_TEST_PG' }, async t => {
  const target = new URL(url)
  assert.equal(target.hostname, '127.0.0.1')
  assert.equal(target.pathname, '/reserve_contract')
  assert.equal(target.search, '')
  const pool = new Pool({ connectionString: url, max: 8 })
  t.after(() => pool.end())
  await installTestPostgres(pool)
  await installTestPostgres(pool)
  await t.test('a malformed command key cannot replay the replacement character receipt', async () => {
    const scope = randomUUID()
    const reserve = createReserve({ clock, storage: scope => createPostgresStorage(pool, { scope }) })
    await reserve.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog())
    const { bookings } = reserve.forRequest({ scope, principal: 'customer' })
    const input = { plan: visits([stage]), key: 'intent-\ufffd' }
    const receipt = await bookings.create(input)
    for (const key of ['intent-\ud800', 'intent-\udfff']) {
      await assert.rejects(bookings.create({ ...input, key }), { code: 'invalid_input' })
    }
    assert.deepEqual(await bookings.create(input), receipt)
  })
  await t.test('resource, day and time lock compatibility', t => verifyDayLocks(t, pool))
  await t.test('time locks serialize overlapping, offset visits across staff sharing three units', async () => {
    const scope = randomUUID()
    const setup = catalog(16)
    setup.resources.find(r => r.id === 'pool').quantity = 3
    const store = createPostgresStorage(pool, { scope, locking: 'resource-time', prepared: true })
    const host = createReserve({ clock, storage: () => store, settings: { slotStepMinutes: 5 } })
    await host.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(setup)
    const attempt = i => host.forRequest({ scope, principal: 'customer-' + i, timezone: 'UTC' })
      .bookings.create({ key: 'race', plan: visits([{ ...stage, resource: 'staff' + i,
        startTime: new Date(Date.parse(stage.startTime) + (i % 10) * 300000).toISOString() }]) })
    const results = await Promise.allSettled(Array.from({ length: 16 }, (_, i) => attempt(i)))
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 3)
    assert.equal(results.filter(r => r.reason?.code === 'slot_taken').length, 13)
    for (const [i, result] of results.entries()) {
      if (result.status === 'fulfilled') assert.deepEqual(await attempt(i), result.value)
    }
    const { rows } = await pool.query(`SELECT count(*)::int AS n FROM reserve_core.allocations
      WHERE scope=$1 AND resource='pool'`, [scope])
    assert.equal(rows[0].n, 3)
  })
  const scope = randomUUID()
  const storage = scope => createPostgresStorage(pool, { scope })
  await t.test('a failed creation event leaves no claim, allocations or receipt and allows retry', async () => {
    const scope = randomUUID()
    const ids = ['one', 'collision', 'two', 'collision', 'retry', 'ok']
    const store = createPostgresStorage(pool, { scope, prepared: true, combineReads: true, locking: 'resource-day' })
    const host = createReserve({ storage: () => store, clock, newId: () => ids.shift(), outbox: ['mail'] })
    await host.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog())
    const api = host.forRequest({ scope, principal: 'staff' })
    await api.bookings.create({ key: 'first', plan: visits([stage]) })
    const input = { key: 'second', plan: visits([{ ...stage, startTime: '2032-01-05T11:00:00Z' }]) }
    await assert.rejects(api.holds.create(input), { code: '23505' })
    await store.transaction(async tx => {
      assert.equal(await tx.claim('two'), undefined)
      assert.equal(await tx.command('staff', 'second'), undefined)
      assert.equal((await tx.event('collision')).id, 'one')
    })
    const [row] = (await pool.query('SELECT count(*)::int AS n FROM reserve_core.allocations WHERE scope=$1 AND claim=$2',
      [scope, 'two'])).rows
    assert.equal(row.n, 0)
    const receipt = await api.holds.create(input)
    assert.equal(receipt.id, 'retry')
    assert.deepEqual(await api.holds.create(input), receipt)
    assert.equal((await host.outbox.inspectOutbox({ scope, consumer: 'mail' })).pending, 2)
  })
  await t.test('combined and separate creation serialize the last unit and replay the winner', async () => {
    const scope = randomUUID()
    const hosts = [
      { locking: 'resource-time', prepared: true, combineReads: true },
      { locking: 'resource-day', prepared: true, combineReads: true },
      { locking: 'resource-time', combineReads: false },
      { locking: 'resource', combineWrites: false },
      { locking: 'resource' },
    ].map(options => createReserve({ clock, storage: () => createPostgresStorage(pool, { scope, ...options }) }))
    await hosts[0].forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog())
    const attempt = i => hosts[i % hosts.length].forRequest({ scope, principal: 'staff-' + i })
      .bookings.create({ key: 'last', plan: visits([{ ...stage, resource: 'staff' + (i % 2) }]) })
    const results = await Promise.allSettled(Array.from({ length: 24 }, (_, i) => attempt(i)))
    const winner = results.findIndex(r => r.status === 'fulfilled')
    assert(winner >= 0)
    assert.equal(results.filter(r => r.reason?.code === 'slot_taken').length, 23)
    assert.deepEqual(await attempt(winner), results[winner].value)
    const { rows } = await pool.query('SELECT resource FROM reserve_core.allocations WHERE scope=$1 ORDER BY resource', [scope])
    assert.deepEqual(rows.map(row => row.resource), ['pool', 'staff' + (winner % 2)])
  })
  await t.test('a combined read is provisional and replay ignores later catalog changes', async () => {
    const scope = randomUUID()
    const store = createPostgresStorage(pool, { scope, combineReads: true })
    const input = { key: 'revision', plan: visits([stage]) }
    const request = { scope, principal: 'customer' }
    const host = createReserve({ storage: () => store, clock })
    await host.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog())
    const changing = { ...store, singleCreate: work => store.singleCreate(tx => {
      const lock = tx.lock
      tx.lock = async (...args) => {
        await pool.query(`UPDATE reserve_core.catalog SET body=jsonb_set(body, '{duration}', '45')
          WHERE scope=$1 AND kind='services' AND ref='visit'`, [scope])
        return lock.apply(tx, args)
      }
      return work(tx)
    }) }
    const first = createReserve({ storage: () => changing, clock }).forRequest(request)
    await assert.rejects(first.bookings.create(input), { code: 'catalog_changed' })
    const api = host.forRequest(request)
    const receipt = await api.bookings.create(input)
    assert.equal((await store.claim(receipt.id)).lines[0].endTime, '2032-01-05T09:45:00.000Z')
    await pool.query(`DELETE FROM reserve_core.catalog WHERE scope=$1 AND kind='services'`, [scope])
    assert.deepEqual(await api.bookings.create(input), receipt)
    await assert.rejects(api.bookings.create({ ...input, plan: visits([{ ...stage, service: 'other' }]) }),
      { code: 'key_reused' })
  })
  await t.test('single-create decorators keep control of reads, claim and journal writes', async () => {
    const scope = randomUUID()
    const store = createPostgresStorage(pool, { scope, combineReads: true })
    const calls = []
    const decorated = { ...store, singleCreate: work => store.singleCreate(tx => {
      assert.equal({ ...tx }.insertAndRecord, undefined)
      assert.equal({ ...tx }.readCreation, undefined)
      for (const name of ['command', 'services', 'save', 'record', 'enqueue']) {
        const original = tx[name]
        tx[name] = (...args) => { calls.push(name); return original.call(tx, ...args) }
      }
      return work(tx)
    }) }
    const host = createReserve({ storage: () => decorated, clock })
    await host.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog())
    await host.forRequest({ scope, principal: 'customer' }).bookings.create({ key: 'new', plan: visits([stage]) })
    assert.deepEqual(calls, ['command', 'services', 'save', 'record', 'enqueue'])
  })
  await t.test('a conflicting event rolls back the combined journal insert', async () => {
    const store = storage(randomUUID())
    const receipt = { id: 'claim', revision: 1, status: 'pending', expiresAt: null }
    const row = { intent: 'create', receipt }
    const event = { ...receipt, principal: 'staff', eventId: 'event', action: 'create', occurredAt: clock() }
    await store.transaction(async tx => {
      assert.equal({ ...tx }.recordAndEnqueue, undefined)
      await tx.recordAndEnqueue('first', row, event)
    })
    await assert.rejects(store.transaction(tx => tx.recordAndEnqueue('second', row, event)), { code: '23505' })
    await store.transaction(async tx => {
      assert.deepEqual(await tx.command('staff', 'first'), row)
      assert.equal(await tx.command('staff', 'second'), undefined)
      assert.deepEqual(await tx.event('event'), event)
    })
  })
  await t.test('a second process rechecks parallel pool demand after commit', () => raceSharedPool(pool, false))
  await t.test('a second process can book parallel steps after rollback', () => raceSharedPool(pool, true))
  for (const [name, check] of storageChecks) {
    await t.test(name, () => check(storage(randomUUID())))
  }
  await t.test('series SQL, cached reads and buffered writes expire with their own session', async () => {
    await installSeries(pool)
    const lost = { code: 'transaction_lost', status: 503 }
    for (const rollback of [false, true]) {
      const session = postgresContext({ pool, scope: randomUUID(), actor: 'owner' })
      const seriesId = randomUUID()
      let retained, writer
      const result = session.transaction(false, async journal => {
        retained = journal
        await journal.saveCreation('first', {}, { seriesId, revision: 1, occurrences: [] })
        await journal.load(seriesId, true)
        assert.equal(await journal.store.claim('missing'), undefined)
        await journal.store.transaction(async tx => { writer = tx })
        await assert.rejects(writer.lock([], []), lost)
        await assert.rejects(writer.claim('missing'), lost)
        await assert.rejects(writer.enqueue({}), lost)
        await assert.rejects(writer.record('owner', 'late', {}), lost)
        await assert.rejects(writer.setDelivery('late', {}), lost)
        if (rollback) throw Error('abort')
      })
      if (rollback) await assert.rejects(result, /abort/)
      else await result
      await session.transaction(true, async journal => {
        await assert.rejects(retained.store.claim('missing'), lost)
        await assert.rejects(retained.resources(['missing']), lost)
        await assert.rejects(retained.load(seriesId, false), lost)
        await assert.rejects(retained.creation('first', {}), lost)
        await assert.rejects(retained.saveCreation('late', {}, { seriesId: randomUUID() }), lost)
        assert.equal(!!await journal.load(seriesId, false), !rollback)
      })
    }
  })
  await t.test('joined series occupancy', async () => {
    const id = randomUUID()
    let retained
    await verifySeriesOccupancy(storage(id), work => withPostgresTransaction(pool, tx => {
      retained = tx.storage(id).busy
      return work({ busy: retained })
    }))
    await assert.rejects(retained(['pool'], 0, 100, 0, new Set()), { code: 'transaction_lost' })
  })
  await t.test('separate admin and request bindings roll back together', async () => {
    const scope = randomUUID()
    const host = createReserve({ storage, clock })
    const provision = createReserveFactory({ clock })
    let receipt
    await assert.rejects(withPostgresTransaction(pool, async tx => {
      const admin = provision(tx.storage).forAdmin({ scope, grants: { manageCatalog: true } })
      await admin.catalog.apply(catalog())
      const api = host.inTransaction(tx).forRequest({ scope, principal: 'customer' })
      receipt = await api.bookings.create({ key: 'first', plan: visits([stage]) })
      throw Error('abort provisioning')
    }), /abort provisioning/)
    assert.equal((await storage(scope).services(['visit'])).size, 0)
    assert.equal(await storage(scope).claim(receipt.id), undefined)
  })
  await t.test('explicit transaction binding keeps scopes, receipts and outbox jobs on the host client', async () => {
    const scopes = [randomUUID(), randomUUID()]
    const observed = []
    const host = createReserve({
      storage, clock, settings: { pendingMs: 120000 }, observe: e => observed.push(e),
      outbox: ['mail'], plugins: [{ name: 'notify', consumers: [{ name: 'mail', deliver() {} }] }],
    })
    const ctx = scope => ({ scope, principal: 'customer' })
    const input = { key: 'same-key', plan: visits([stage]) }
    const receipts = []
    const provision = createReserveFactory({ clock })
    let retained
    await withPostgresTransaction(pool, async tx => {
      const joined = host.inTransaction(tx)
      assert.deepEqual(Object.keys(joined), ['forRequest'])
      for (const scope of scopes) {
        await provision(tx.storage).forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog())
        const api = joined.forRequest(ctx(scope))
        const receipt = await api.bookings.create(input)
        assert.equal(receipt.expiresAt, clock() + 120000)
        assert.equal((await api.bookings.get({ id: receipt.id })).id, receipt.id)
        assert.equal(await storage(scope).claim(receipt.id), undefined)
        receipts.push(receipt)
        retained = api
      }
      assert.notEqual(receipts[0].id, receipts[1].id)
      await assert.rejects(retained.bookings.get({ id: receipts[0].id }), { code: 'not_found' })
    })
    assert.deepEqual(observed.filter(e => e.operation === 'bookings.create').map(e => e.joined), [true, true])
    await assert.rejects(retained.availability.search(query), { code: 'transaction_lost' })
    await assert.rejects(retained.bookings.create(input), { code: 'transaction_lost' })
    for (const [i, scope] of scopes.entries()) {
      assert.deepEqual(await host.forRequest(ctx(scope)).bookings.create(input), receipts[i])
      assert.equal((await host.outbox.inspectOutbox({ scope, consumer: 'mail' })).pending, 1)
    }
  })
  await t.test('one statement replaces a claim and its allocations only at the expected revision', async () => {
    const scope = randomUUID()
    const store = storage(scope)
    const claim = {
      id: 'one', actor: 'owner', revision: 1, status: 'held', expiresAt: 50,
      lines: ['room', 'staff'].map(resource => ({ resource, blockedStart: 10, blockedEnd: 20, units: 1 })),
    }
    const busy = now => store.busy(['room', 'staff'], 0, 100, now)
    async function save(next) {
      return withPostgresTransaction(pool, async ({ client, storage }) => {
        const query = client.query
        let calls = 0
        client.query = function (...args) {
          calls++
          return query.apply(this, args)
        }
        try {
          await storage(scope).transaction(tx => tx.save(next))
        } finally {
          client.query = query
          assert.equal(calls, 1)
        }
      })
    }
    await save(claim)
    assert.equal((await busy(0)).length, 2)
    assert.deepEqual(await busy(50), [])
    const moved = {
      ...claim, revision: 2, status: 'confirmed', expiresAt: null,
      lines: [{ resource: 'room', blockedStart: 30, blockedEnd: 40, units: 2 }],
    }
    await save(moved)
    await assert.rejects(save({ ...moved, status: 'cancelled' }), { code: 'stale_revision' })
    await assert.rejects(save({ ...moved, revision: 3, lines: [{ ...moved.lines[0], units: 0 }] }), { code: '23514' })
    assert.deepEqual(await store.claim(claim.id), moved)
    assert.deepEqual(await busy(50), [{ ...moved.lines[0], expiresAt: null }])
    await save({ ...moved, revision: 3, status: 'cancelled' })
    assert.deepEqual(await busy(0), [])
  })
  await t.test('automatic assignment serializes the whole team, including rollback and concurrent retries', async () => {
    for (const assignment of ['round-robin', 'least-loaded']) {
      const scope = randomUUID()
      const request = { scope, principal: 'customer', offering: 'service' }
      const definitions = [{
        id: 'service', version: 1,
        steps: [{ key: 'doctor', serviceId: 'other', resources: query.resources, assignment }],
      }]
      const bind = storage => createReserve({ storage, clock, definitions })
      await bind(storage).forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog())
      const api = bind(storage).forRequest(request)
      const [offer] = await api.availability.findPlans({ range: query.range, limit: 1 })
      const command = { key: 'automatic', plan: offer.plan, autoAssign: 'doctor' }
      await assert.rejects(withPostgresTransaction(pool, async ({ storage }) => {
        const joined = bind(storage).forRequest(request)
        const receipt = await joined.bookings.create(command)
        assert.deepEqual((await joined.bookings.get({ id: receipt.id })).plan.steps[0].resourceIds, ['staff0'])
        throw Error('host rollback')
      }), /host rollback/)
      const guarded = bind(scope => ({
        ...storage(scope),
        singleCreate() { assert.fail('automatic assignment requires the whole team') },
      })).forRequest(request)
      const first = await guarded.bookings.create(command)
      assert.deepEqual((await api.bookings.get({ id: first.id })).plan.steps[0].resourceIds, ['staff0'])
      const next = { ...command, key: 'second' }
      const results = await Promise.all(Array.from({ length: 8 }, () => api.bookings.create(next)))
      for (const receipt of results) assert.deepEqual(receipt, results[0])
      assert.deepEqual((await api.bookings.get({ id: results[0].id })).plan.steps[0].resourceIds, ['staff1'])
      const later = { ...command, plan: { ...offer.plan,
        steps: [{ ...offer.plan.steps[0], startTime: '2032-01-05T11:00Z', endTime: '2032-01-05T12:00Z' }],
      } }
      const attempts = await Promise.allSettled(Array.from({ length: 6 }, (_, i) =>
        bind(storage).forRequest(request).bookings.create({ ...later, key: 'concurrent' + i })))
      const saved = attempts.filter(r => r.status === 'fulfilled')
      assert.equal(saved.length, 2)
      for (const result of attempts.filter(r => r.status === 'rejected')) assert.equal(result.reason.code, 'slot_taken')
      const plans = await Promise.all(saved.map(r => api.bookings.get({ id: r.value.id })))
      assert.deepEqual(plans.map(b => b.plan.steps[0].resourceIds[0]).sort(), ['staff0','staff1'])
      // Every person is free for all four times. Only the locked workload
      // read can distribute these requests across independent SQL sessions.
      const independent = await Promise.all([12, 13, 14, 15].map(hour =>
        bind(storage).forRequest(request).bookings.create({
          ...command, key: 'independent' + hour,
          plan: { ...offer.plan, steps: [{
            ...offer.plan.steps[0], startTime: '2032-01-05T' + hour + ':00Z',
            endTime: '2032-01-05T' + (hour + 1) + ':00Z',
          }] },
        })))
      const assigned = await Promise.all(independent.map(({ id }) => api.bookings.get({ id })))
      assert.deepEqual(assigned.map(b => b.plan.steps[0].resourceIds[0]).sort(), ['staff0', 'staff0', 'staff1', 'staff1'])
      for (const table of ['claims', 'commands', 'allocations', 'events']) {
        const result = await pool.query('SELECT 1 FROM reserve_core.' + table + ' WHERE scope=$1', [scope])
        assert.equal(result.rowCount, 8)
      }
    }
  })
  await t.test('best-fit sees committed neighbors, ignores rolled-back visits and replays the assigned hold', async () => {
    const scope = randomUUID()
    const definitions = [{
      id: 'consultation', version: 1,
      steps: [{ key: 'doctor', serviceId: 'other', resources: query.resources, assignment: 'best-fit' }],
    }]
    const request = {scope, principal: 'customer', offering: 'consultation'}
    const bind = storage => createReserve({ storage, clock, definitions })
    const reserve = bind(storage)
    await reserve.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog())
    const api = reserve.forRequest(request)
    const offers = await api.availability.findPlans({ range: query.range, projection: 'starts', limit: 5 })
    const command = i => ({plan:offers[i].plan, key:'offer'+i, autoAssign:'doctor'})
    await assert.rejects(withPostgresTransaction(pool, async ({storage}) => {
      await bind(storage).forRequest(request).bookings.create(command(0))
      throw Error('rollback')
    }), /rollback/)
    const first = await api.bookings.create(command(0))
    const [hold,replay] = await Promise.all([api.holds.create(command(4)),api.holds.create(command(4))])
    assert.deepEqual(replay,hold)
    const second = await api.holds.convert({id:hold.id, revision:hold.revision, key:'convert'})
    const middle = await api.bookings.create(command(2))
    const views = await Promise.all([first,second,middle].map(({id}) => api.bookings.get({id})))
    assert.deepEqual(views.map(view=>view.plan.steps[0].resourceIds[0]), ['staff0','staff0','staff1'])
  })
  await testPostgresFaults(t, pool, url)
  await verifyPostgresBoundary(t, url)
  await t.test('independent pools recover outbox rollback, takeover and lost commit response', async t => {
    const scope = randomUUID()
    const other = new Pool({ connectionString: url, max: 1, lock_timeout: 1000 })
    t.after(() => other.end())
    await verifyOutboxRecovery(scope, storage(scope), createPostgresStorage(other, { scope }))
  })
  const reserve = createReserve({ storage, clock })
  const request = { scope, principal: 'customer' }
  const api = reserve.forRequest(request)
  const admin = reserve.forAdmin({ scope, grants: { manageCatalog: true } })
  const seed = catalog()
  await admin.catalog.apply(seed)
  assert.equal((await admin.catalog.apply(seed)).unchanged, 5)
  const schedules = seed.resources[0].schedules
  assert.equal(await admin.schedules.replace({ resourceId: 'staff0', schedules, revision: 0 }), 1)
  await assert.rejects(admin.schedules.replace({ resourceId: 'staff0', schedules, revision: 0 }), { code: 'stale_schedule' })
  const [offer] = await api.availability.search(query)
  const input = { plan: offer.plan, key: 'checkout' }
  for (const [phase, invalid] of [
    ['field validation', { ...input, unexpected: true }],
    ['command parsing', { ...input, key: '' }],
  ]) {
    await t.test(`caught ${phase} failure rolls back earlier joined writes`, async () => {
      const scope = randomUUID()
      await reserve.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog())
      let rejection
      const host = createReserve({ storage, clock, outbox: ['crm'] })
      await assert.rejects(withPostgresTransaction(pool, async tx => {
        const bound = host.inTransaction(tx).forRequest({ ...request, scope })
        await bound.holds.create(input)
        await assert.rejects(bound.bookings.create(invalid), error => {
          rejection = error
          return error.status === 400
        })
      }), error => rejection !== undefined && error === rejection)
      for (const table of ['claims', 'commands', 'allocations', 'events', 'deliveries']) {
        const result = await pool.query('SELECT 1 FROM reserve_core.' + table + ' WHERE scope=$1', [scope])
        assert.equal(result.rowCount, 0, table)
      }
    })
  }
  await t.test('host rollback includes the receipt, allocation, event and queued deliveries', async () => {
    let bound
    const observed = []
    const host = createReserve({ storage, clock, outbox: ['crm'], observe: event => observed.push(event) })
    await assert.rejects(withPostgresTransaction(pool, async tx => {
      bound = host.inTransaction(tx).forRequest(request)
      const held = await bound.holds.create(input)
      assert.equal((await bound.availability.evaluate({ plan: input.plan })).available, false)
      assert.equal(held.status, 'held')
      throw Error('host rollback')
    }), /host rollback/)
    assert.deepEqual(observed.map(e => [e.operation, e.outcome, e.joined]), [
      ['holds.create', 'success', true], ['availability.evaluate', 'conflict', true],
    ])
    assert.equal((await reserve.outbox.inspectOutbox({scope,consumer:'crm'})).pending,0)
    await assert.rejects(bound.availability.search(query), { code: 'transaction_lost' })
    for (const table of ['claims', 'commands', 'allocations', 'events', 'deliveries']) {
      const result = await pool.query('SELECT * FROM reserve_core.' + table + ' WHERE scope=$1', [scope])
      assert.equal(result.rowCount, 0)
    }
  })
  await t.test('one catalog statement locks resources in order before sharing services', async () => {
    const scope = randomUUID()
    await reserve.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog())
    const started = Promise.withResolvers()
    const row = `SELECT ref FROM reserve_core.catalog WHERE scope=$1 AND kind=$2 AND ref=$3`
    let pending
    await withPostgresTransaction(pool, async ({ client }) => {
      await client.query(row + ' FOR UPDATE', [scope, 'resources', 'staff1'])
      pending = withPostgresTransaction(pool, async host => {
        await host.client.query("SET LOCAL lock_timeout='5s'")
        started.resolve((await host.client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid)
        const query = host.client.query
        let calls = 0
        host.client.query = function (...args) {
          calls++
          return query.apply(this, args)
        }
        try {
          const locked = await host.storage(scope).transaction(tx =>
            tx.lock(['staff1', 'staff0'], ['visit', 'other']))
          assert.equal(calls, 1)
          assert.deepEqual([...locked.resources.keys()], ['staff0', 'staff1'])
          assert.equal(locked.services.get('visit').duration, 45)
          await pool.query(row + ' FOR SHARE NOWAIT', [scope, 'services', 'visit'])
          await assert.rejects(pool.query(row + ' FOR UPDATE NOWAIT', [scope, 'services', 'visit']),
            { code: '55P03' })
        } finally {
          host.client.query = query
        }
      })
      pending.catch(error => started.reject(error))
      const pid = await started.promise
      await waitForLock(client, pending, { waiter: pid, operation: 'checkout behind staff1' })
      // The waiter holds staff0 even though staff1 was listed first.
      await assert.rejects(pool.query(row + ' FOR SHARE NOWAIT', [scope, 'resources', 'staff0']),
        { code: '55P03' })
      // Services remain editable until the last resource is locked.
      await client.query(row + ' FOR UPDATE NOWAIT', [scope, 'services', 'visit'])
      await client.query(`UPDATE reserve_core.catalog SET body=jsonb_set(body, '{duration}', '45')
        WHERE scope=$1 AND kind='services' AND ref='visit'`, [scope])
    })
    await pending
    for (const [resources, services] of [[['missing'], ['visit']], [['staff0'], ['missing']]]) {
      await assert.rejects(storage(scope).transaction(tx => tx.lock(resources, services)),
        { code: 'unknown_resource_or_service', status: 404 })
    }
  })
  await t.test('a waiting checkout uses the service revision returned by the lock', async () => {
    const scope = randomUUID()
    await reserve.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog())
    const request = { scope, principal: 'customer' }
    const input = { key: 'concurrent-edit', plan: visits([stage]) }
    const started = Promise.withResolvers()
    let pending
    await withPostgresTransaction(pool, async ({ client }) => {
      await client.query(`UPDATE reserve_core.catalog
        SET body=jsonb_set(body, '{duration}', '45')
        WHERE scope=$1 AND kind='services' AND ref='visit'`, [scope])
      pending = withPostgresTransaction(pool, async host => {
        await host.client.query("SET LOCAL lock_timeout='5s'")
        started.resolve((await host.client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid)
        return createReserve({ storage: host.storage, clock }).forRequest(request).bookings.create(input)
      })
      pending.catch(error => started.reject(error))
      const pid = await started.promise
      await waitForLock(client, pending, { waiter: pid, operation: 'checkout behind service edit' })
    })
    await assert.rejects(pending, { code: 'catalog_changed' })
    assert.equal(await storage(scope).transaction(tx => tx.command(request.principal, input.key)), undefined)
    const retry = await reserve.forRequest(request).bookings.create(input)
    assert.equal((await storage(scope).claim(retry.id)).lines[0].endTime, '2032-01-05T09:45:00.000Z')
  })
  await t.test('same key converges and competing plans cannot both occupy a room', async () => {
    const receipts = await Promise.all(Array.from({ length: 8 }, () => api.holds.create(input)))
    for (const row of receipts) assert.deepEqual(row, receipts[0])
    const { id, revision } = receipts[0]
    const visit = await api.holds.convert({ id, revision, key: 'buy' })
    assert.deepEqual((await api.bookings.get({ id })).plan, input.plan)
    const moved = await api.bookings.reschedule({ id, revision: visit.revision, key: 'move', startTime: '2032-01-05T12:00Z' })
    assert.equal((await storage(scope).busy(['pool'], clock(), Date.parse('2032-01-05T10:00Z'), clock())).length, 0)
    await api.bookings.cancel({ id, revision: moved.revision, key: 'cancel' })
    const requests = ['staff0', 'staff1'].map(resource =>
      api.bookings.create({ plan: visits([{ ...stage, resource }]), key: resource }))
    const results = await Promise.allSettled(requests)
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1)
    assert.equal(results.find(r => r.status === 'rejected').reason.code, 'slot_taken')
    const events = await pool.query('SELECT * FROM reserve_core.events WHERE scope=$1', [scope])
    assert.equal(events.rowCount, 5)
    assert.equal(await storage(randomUUID()).claim(id), undefined)
  })
  await t.test('a migration restarts from the first row after losing a committed batch response', async () => {
    const scope = randomUUID()
    const host = createReserve({ storage, clock, constraints: { maxActivePerOwner: 1 } })
    await host.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog())
    const snapshots = new Map()
    const rows = Array.from({ length: 501 }, (_, i) => {
      const claim = historical(String(i + 1))
      snapshots.set(claim.id, claim)
      return { id: claim.id, status: i === 0 ? 'confirmed' : 'cancelled', items: claim.lines }
    })
    const input = { scope, grants: { importClaims: true }, rows, snapshots, dryRun: false }
    const interrupted = {
      async importClaims(batch) {
        const result = await host.importClaims(batch)
        assert.equal(result.inserted, 500)
        throw new Error('lost response')
      },
    }
    await assert.rejects(importPayload3Export(interrupted, input), /lost response/)
    assert.equal((await storage(scope).claim('500')).revision, 1)
    assert.equal(await storage(scope).claim('501'), undefined)
    assert.deepEqual(await importPayload3Export(host, input),
      { dryRun: false, batches: 2, planned: 1, inserted: 1, unchanged: 500 })
    assert.deepEqual(await importPayload3Export(host, input),
      { dryRun: false, batches: 2, planned: 0, inserted: 0, unchanged: 501 })
  })
  await t.test('owner quotas', t => verifyOwnerQuotas(t, pool))
  await t.test('competing workers promote blocked jobs once and retain replay receipts after drain', async () => {
    const scope = randomUUID()
    await reserve.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog())
    const targets = ['crm', 'mail']
    const { bookings } = createReserve({ storage, clock, outbox: targets })
      .forRequest({ scope, principal: 'customer' })
    const input = { key: 'create', plan: visits([stage]) }
    const created = await bookings.create(input)
    const cancel = { key: 'cancel', id: created.id, revision: created.revision }
    const cancelled = await bookings.cancel(cancel)
    const sent = []
    const worker = () => createReserve({ storage, clock, plugins: [{ name: 'delivery',
      consumers: targets.map(name => ({
        name, deliver(event, { deliveryId }) { sent.push({ name, event, deliveryId }) },
      })),
    }] })
    const poll = () => worker().outbox.drainOutbox({ scope, limit: 1 })
    for (let i = 0; i < 4; i++) {
      const results = await Promise.all([poll(), poll()])
      for (const result of results) assert.deepEqual(result.failures, [])
    }
    assert.equal(new Set(sent.map(row => row.deliveryId)).size, 4)
    for (const consumer of targets) {
      assert.deepEqual(sent.filter(row => row.name === consumer).map(row => row.event.revision), [1, 2])
      assert.equal((await worker().outbox.inspectOutbox({ scope, consumer })).pending, 0)
    }
    assert.deepEqual(await bookings.create(input), created)
    assert.deepEqual(await bookings.cancel(cancel), cancelled)
    for (const { event } of sent.slice()) await worker().outbox.dispatch({ scope, event })
    assert.deepEqual(await poll(), { delivered: 0, skipped: 0, failures: [] })
    assert.equal(sent.length, 4)
  })
  // Keep the worker on one identified backend across lease, send and acknowledgment.
  const workerPool = new Pool({ connectionString: url, max: 1, idleTimeoutMillis: 0 })
  t.after(() => workerPool.end())
  const workerStorage = scope => createPostgresStorage(workerPool, { scope })
  const { rows: [{ pid: waiter }] } = await workerPool.query('SELECT pg_backend_pid() AS pid')
  await t.test('poll reads delivery and event after a competing acknowledgment releases the lock', async () => {
    const scope = randomUUID()
    await reserve.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog())
    const writer = createReserve({ storage, clock, outbox: ['mail'] })
    const { id } = await writer.forRequest({ scope, principal: 'customer' }).bookings.create({
      key: 'book', plan: visits([stage]),
    })
    const worker = createReserve({ storage: workerStorage, clock, plugins: [{
      name: 'probe', consumers: [{ name: 'mail', deliver: () => assert.fail('duplicate delivery') }],
    }] })
    let pending
    try {
      await withPostgresTransaction(pool, async host => {
        await host.storage(scope).transaction(async tx => {
          const { eventId } = await tx.queueHead('mail', id)
          const key = JSON.stringify([scope, eventId, 'mail'])
          await tx.lockKey('delivery', key)
          assert.deepEqual(await tx.deliveryWithEvent(key, eventId), {
            state: await tx.delivery(key), event: await tx.event(eventId),
          })
          assert.equal({ ...tx }.deliveryWithEvent, undefined)
          await host.storage(randomUUID()).transaction(async other => {
            assert.deepEqual(await other.deliveryWithEvent(key, eventId), { state: undefined, event: undefined })
          })
          await tx.lockKey('outbox', JSON.stringify(['mail', id]))
          await tx.setDelivery(key, { status: 'delivered', deliveredAt: clock() })
        })
        pending = worker.outbox.drainOutbox({ scope })
        await waitForLock(host.client, pending, { waiter, operation: 'poll lease', advisory: true })
      })
      assert.deepEqual(await pending, { delivered: 0, skipped: 1, failures: [] })
    } finally {
      await pending?.catch(() => {})
    }
  })
  await t.test('bulk append sees an acknowledgment committed during the queue lock wait', async () => {
    const scope = randomUUID()
    await reserve.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog())
    const { bookings } = createReserve({ storage: workerStorage, clock, outbox: ['mail', 'crm'] })
      .forRequest({ scope, principal: 'customer' })
    const { id } = await bookings.create({ key: 'book', plan: visits([stage]) })
    let pending
    try {
      await withPostgresTransaction(pool, async host => {
        await host.storage(scope).transaction(async tx => {
          await tx.lockKey('outbox', JSON.stringify(['mail', id]))
          const head = await tx.queueHead('mail', id)
          await tx.setDelivery(JSON.stringify([scope, head.eventId, 'mail']),
            { status: 'delivered', deliveredAt: clock() })
        })
        pending = bookings.confirm({ id, revision: 1, key: 'confirm' })
        await waitForLock(host.client, pending, { waiter, operation: 'append', advisory: true })
      })
      await pending
    } finally {
      await pending?.catch(() => {})
    }
    await storage(scope).transaction(async tx => {
      const mail = await tx.queueHead('mail', id)
      assert.equal(mail.revision, 2)
      assert.equal(mail.dueAt, clock())
      assert.equal((await tx.queueHead('crm', id)).revision, 1)
      assert.equal((await tx.outboxStats('crm', clock())).blocked, 1)
    })
  })
  await t.test('one inconsistent queue rolls back the entire bulk append and booking change', async () => {
    const scope = randomUUID()
    await reserve.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog())
    const { bookings } = createReserve({ storage, clock, outbox: ['crm', 'mail'] })
      .forRequest({ scope, principal: 'customer' })
    const { id } = await bookings.create({ key: 'book', plan: visits([stage]) })
    await storage(scope).transaction(async tx => {
      const head = await tx.queueHead('mail', id)
      await tx.setDelivery(JSON.stringify([scope, head.eventId, 'mail']),
        { status: 'queued', job: { ...head, dueAt: null } })
    })
    await assert.rejects(bookings.confirm({ id, revision: 1, key: 'confirm' }),
      { code: 'inconsistent_outbox', status: 503 })
    await storage(scope).transaction(async tx => assert.equal((await tx.claim(id)).revision, 1))
    for (const table of ['commands', 'events', 'deliveries']) {
      const { rowCount } = await pool.query('SELECT 1 FROM reserve_core.' + table + ' WHERE scope=$1', [scope])
      assert.equal(rowCount, table === 'deliveries' ? 2 : 1)
    }
  })
  await t.test('an acknowledgment waits for a concurrent append before promoting the next revision', async () => {
    const scope = randomUUID()
    await reserve.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog())
    const request = {scope, principal:'customer'}
    const writer = storage => createReserve({ storage, clock, outbox:['crm'] }).forRequest(request)
    const {id} = await writer(storage).bookings.create({key:'book',plan:visits([stage])})
    const started = Promise.withResolvers()
    const finish = Promise.withResolvers()
    const sent = []
    const worker = createReserve({storage: workerStorage,clock,plugins:[{name:'notify',consumers:[{
      name:'crm', async deliver(event) {
        sent.push(event.revision)
        started.resolve()
        await finish.promise
      },
    }]}]})
    const pending = worker.outbox.drainOutbox({scope})
    pending.then(result => started.reject(result.failures[0]?.error), started.reject)
    try {
      await started.promise
      await withPostgresTransaction(pool, async host => {
        await writer(host.storage).bookings.confirm({id,revision:1,key:'confirm'})
        finish.resolve()
        await waitForLock(host.client, pending, { waiter, operation: 'acknowledgment', advisory: true })
      })
    } finally {
      finish.resolve()
    }
    assert.equal((await pending).delivered,1)
    assert.equal((await worker.outbox.drainOutbox({scope})).delivered,1)
    assert.equal((await worker.outbox.drainOutbox({scope})).delivered,0)
    assert.deepEqual(sent,[1,2])
  })
  await t.test('1000 simultaneous attempts and 100 replays leave one booking, receipt and event', async () => {
    const scope = randomUUID()
    await reserve.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog())
    const plan = visits([stage])
    const outcomes = {}
    const measured = createReserve({ storage, clock, observe({outcome, reason}) {
      const key = reason ?? outcome
      outcomes[key] = (outcomes[key] ?? 0) + 1
    } })
    const clients = Array.from({ length: 1000 }, (_, i) =>
      measured.forRequest({ scope, principal: 'customer-' + i }))
    const book = client => client.bookings.create({ key: 'checkout', plan })
    const results = await Promise.allSettled(clients.map(book))
    const winners = results.filter(r => r.status === 'fulfilled')
    assert.equal(winners.length, 1)
    for (const result of results) {
      if (result.status === 'rejected') assert.equal(result.reason.code, 'slot_taken')
    }
    const winner = clients[results.indexOf(winners[0])]
    const replays = await Promise.all(Array.from({ length: 100 }, () => book(winner)))
    for (const row of replays) assert.deepEqual(row, winners[0].value)
    assert.deepEqual(outcomes, { success: 1, slot_taken: 999, replay: 100 })
    for (const table of ['claims', 'commands', 'events']) {
      const result = await pool.query('SELECT * FROM reserve_core.' + table + ' WHERE scope=$1', [scope])
      assert.equal(result.rowCount, 1)
    }
  })
})

test('calendar snapshots survive pool replacement and fence concurrent workers', { skip: !url && 'set RESERVE_TEST_PG' }, async t => {
  const { installCalendarStore, createPostgresCalendarStore } = await import('@akariworks/reserve-calendar/postgres')
  const target = new URL(url)
  assert.equal(target.hostname, '127.0.0.1')
  assert.equal(target.pathname, '/reserve_contract')
  assert.equal(target.search, '')
  const first = new Pool({ connectionString: url, max: 1 })
  const second = new Pool({ connectionString: url, max: 1 })
  t.after(() => Promise.all([first.end(), second.end()]))
  await installCalendarStore(first)
  await installCalendarStore(second)
  let now = clock()
  const a = createPostgresCalendarStore(first, { clock: () => now })
  const b = createPostgresCalendarStore(second, { clock: () => now })
  const binding = { scope: randomUUID(), code: 'staff', resource: 'staff0', bindingId: 'v1', maxAgeMs: 100 }
  const other = { ...binding, scope: randomUUID() }
  const coverage = { from: 1, to: 1000 }
  const page = { scope: binding.scope, bindingId: 'v1', busy: [{ start: 5, end: 9 }], version: 'a', coverage, complete: true }
  await a.bind(binding)
  await b.bind(other)
  await a.refresh(binding, coverage, async () => page)
  await b.bind(binding)
  assert.equal((await b.read(binding)).version, 'a')
  assert.equal(await b.read(other), undefined)
  await assert.rejects(a.refresh(binding, coverage, async ({ cursor }) => cursor
    ? { ...page, version: 'different' }
    : { ...page, complete: false, cursor: 'next' }), { code: 'calendar_unavailable' })
  assert.equal((await b.read(binding)).version, 'a')
  const attempt = async (action, response = page) => {
    const entered = Promise.withResolvers()
    const finish = Promise.withResolvers()
    const pending = a.refresh(binding, coverage, async () => {
      entered.resolve()
      return finish.promise
    })
    await entered.promise
    assert.equal(first.idleCount, 1)
    await action()
    finish.resolve(response)
    assert.equal(await pending, false)
  }
  await attempt(() => b.refresh(binding, coverage, async () => ({ ...page, version: 'b' })))
  await attempt(() => b.refresh(binding, coverage, async () => ({ ...page, version: 'b' })), { revoked: true })
  assert.equal((await a.read(binding)).version, 'b')
  await assert.rejects(a.refresh(binding, coverage, async () => ({ ...page, complete: false })))
  assert.equal((await b.read(binding)).version, 'b')
  await attempt(async () => { await b.revoke(binding); await b.bind(binding) })
  assert.equal(await a.read(binding), undefined)
  const updated = { ...binding, bindingId: 'v2', resource: 'staff1' }
  await attempt(() => b.bind(updated))
  await a.refresh(updated, coverage, async ({ cursor }) => cursor
    ? { ...page, bindingId: 'v2', busy: [{ start: 10, end: 15 }] }
    : { ...page, bindingId: 'v2', complete: false, cursor: 'next' })
  assert.deepEqual((await b.read(updated)).intervals, [
    { resource: 'staff1', blockedStart: 5, blockedEnd: 9 },
    { resource: 'staff1', blockedStart: 10, blockedEnd: 15 },
  ])
  now += 101
  assert.equal(await a.read(updated), undefined)
  await b.revoke(updated)
  await a.revoke(other)
})
