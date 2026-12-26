import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { test, after } from 'node:test'
import { createReserve } from '@akariworks/reserve'
import { storageChecks } from '../../contract/transaction-lifetime.ts'
import { verifyOutboxRecovery } from '../../contract/outbox-recovery.ts'
import { verifySeriesOccupancy } from '../../contract/series-occupancy.ts'
import { catalog, clock, stage, visits } from '../../contract/fixtures.ts'
import { connect, myPool } from './db.mjs'
import { mysqlStorage } from './mysql.mjs'

const db = await connect()
const other = myPool()
console.log(db.info)
after(async () => {
  await Promise.all([db.close(), other.end()])
})
for (const [name, store] of Object.entries(db.stores)) {
  for (const [label, check] of storageChecks)
    test(name + ' ' + label, () => check(store(randomUUID())))
  test(name + ' series occupancy (reader only)', () => {
    const s = store(randomUUID())
    return verifySeriesOccupancy(s, (work) => s.transaction(work))
  })
  test(name + ' outbox recovery', () => {
    const scope = randomUUID()
    return verifyOutboxRecovery(
      scope,
      store(scope),
      name.startsWith('mysql') ? mysqlStorage(other, scope, name === 'mysqlDays') : store(scope),
    )
  })
  test(name + ' contention and replay', async () => {
    const reserve = createReserve({ storage: store, clock })
    const scope = randomUUID()
    await reserve.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog())
    const { bookings } = reserve.forRequest({ scope, principal: 'owner' })
    const wave = (work) => Promise.all(Array.from({ length: 24 }, (_, i) => work(i)))
    const input = { key: 'A', plan: visits([stage]) }
    const same = await wave(() => bookings.create(input))
    for (const result of same) assert.deepEqual(result, same[0])
    await bookings.cancel({ id: same[0].id, key: 'cancel', revision: 1 })
    assert.deepEqual(await bookings.create(input), same[0])
    const race = await wave(async (i) => {
      try {
        return await bookings.create({
          key: i ? 'choice' + i : 'a',
          plan: visits([{ ...stage, resource: 'staff' + (i % 2) }]),
        })
      } catch (e) {
        assert.equal(e.code, 'slot_taken')
        return null
      }
    })
    assert.equal(race.filter(Boolean).length, 1)
  })
}
test('mysql discard unfinished work, rollback even when SQL failure caught', async () => {
  const s = db.stores.mysql(randomUUID())
  const record = {
    intent: 'one',
    receipt: { id: 'a', revision: 1, status: 'pending', expiresAt: null },
  }
  await assert.rejects(
    s.transaction(async (tx) => {
      void tx.record('owner', 'x', record)
    }),
    { code: 'transaction_lost' },
  )
  await assert.rejects(
    s.transaction(async (tx) => {
      await tx.record('owner', 'x', record)
      await assert.rejects(tx.record('owner', 'x', record), { code: 'ER_DUP_ENTRY' })
    }),
    { code: 'ER_DUP_ENTRY' },
  )
  assert.equal(await s.transaction((tx) => tx.command('owner', 'x')), undefined)
})

// A normal journal read can establish an old snapshot *before* locking.
// Interleave A's commit deterministically between the two reads on B.
for (const isolation of ['REPEATABLE READ', 'READ COMMITTED']) {
  test('InnoDB visibility after catalog lock: ' + isolation, async () => {
    const scope = randomUUID()
    const store = db.stores.mysql(scope)
    await store.transaction((tx) => tx.insertCatalog('resources', catalog().resources[0]))
    const a = await db.my.getConnection()
    const b = await other.getConnection()
    const lock =
      "SELECT ref FROM rc3_catalog WHERE scope=? AND kind='resources' AND ref='staff0' FOR UPDATE"
    const read =
      "SELECT claim FROM rc3_allocations WHERE scope=? AND resource='staff0' AND low<20 AND high>10"
    try {
      await a.beginTransaction()
      await a.execute(lock, [scope])
      await b.query('SET TRANSACTION ISOLATION LEVEL ' + isolation)
      await b.beginTransaction()
      await b.execute('SELECT body FROM rc3_commands WHERE scope=? AND principal=? AND k=?', [
        scope,
        'p',
        'k',
      ])
      await a.execute("INSERT INTO rc3_claims VALUES (?,'one',1,JSON_OBJECT(),'p',20)", [scope])
      await a.execute("INSERT INTO rc3_allocations VALUES (?,'one','staff0',10,20,1,NULL)", [scope])
      const waiting = b.execute(lock, [scope])
      await a.commit()
      await waiting
      const [rows] = await b.execute(read, [scope])
      assert.equal(rows.length, isolation === 'READ COMMITTED' ? 1 : 0)
      await b.rollback()
      assert.equal((await store.busy(['staff0'], 10, 20, 0)).length, 1)
    } finally {
      await Promise.all([a.rollback(), b.rollback()])
      a.release()
      b.release()
    }
  })
}

for (const [a, b, minutes] of [
  [true, true, 15],
  [true, true, 45],
  [true, false, 45],
  [false, true, 45],
]) {
  test(`mysql cross-midnight, day keys ${a}/${b}, cleanup ${minutes}`, async () => {
    const scope = randomUUID()
    const seed = catalog()
    for (const slot of seed.resources[0].schedules[0].recurringSlots) {
      slot.startTime = '00:00'
      slot.endTime = '23:59'
    }
    Object.assign(seed.services[1], { duration: 30, bufferTimeAfter: minutes })
    await createReserve({ storage: db.stores.mysql, clock })
      .forAdmin({ scope, grants: { manageCatalog: true } })
      .catalog.apply(seed)
    const request = (pool, days) =>
      createReserve({ storage: (s) => mysqlStorage(pool, s, days), clock }).forRequest({
        scope,
        principal: 'p',
      })
    const plan = (startTime) => visits([{ ...stage, service: 'other', startTime }])
    const results = await Promise.allSettled([
      request(db.my, a).holds.create({ key: 'a', plan: plan('2032-01-05T23:15Z') }),
      request(other, b).bookings.create({ key: 'b', plan: plan('2032-01-06T00:00Z') }),
    ])
    const errors = results.filter((r) => r.status === 'rejected').map((r) => r.reason.code)
    assert.deepEqual(errors, minutes === 15 ? [] : ['slot_taken'])
  })
}

test('bounded PostgreSQL scan covers long allocations, duplicates, expiry and exclusions', async () => {
  const { reader } = await import('../../postgres/reader.js')
  const { bounded } = await import('./bounded.mjs')
  const scope = randomUUID()
  const s = db.stores.pg(scope)
  const split = reader((sql, ...args) => db.pg.query(bounded(sql), [scope, ...args]))
  const day = 86400000
  const lines = [
    [-day, 0],
    [1, day + 2],
    [0, day],
    [0, day + 1],
    [-day, day + 2],
    [-day, day + 2],
  ].map(([blockedStart, blockedEnd]) => ({ resource: 'a', units: 1, blockedStart, blockedEnd }))
  await s.transaction(async (tx) => {
    for (const id of ['one', 'two']) {
      await tx.save({
        id,
        actor: 'p',
        revision: 1,
        status: 'held',
        expiresAt: id === 'one' ? 10 : 20,
        lines,
      })
    }
  })
  for (const [now, omit, count] of [
    [9, undefined, 8],
    [10, undefined, 4],
    [20, undefined, 0],
    [9, 'one', 4],
    [9, new Set(['one', 'two']), 0],
  ]) {
    const args = [['a', 'a'], 0, 1, now, omit]
    const rows = await split.busy(...args)
    assert.equal(rows.length, count)
    const sorted = (r) => r.map((v) => JSON.stringify(v)).sort()
    assert.deepEqual(sorted(rows), sorted(await s.busy(...args)))
  }
})
