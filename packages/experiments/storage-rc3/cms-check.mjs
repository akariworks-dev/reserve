import { randomUUID } from 'node:crypto'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { initTransaction, commitTransaction, killTransaction } from 'payload'
import { sql } from '@payloadcms/db-postgres/drizzle'
import { localRequest } from '../../payload/request.js'
import { catalog, clock, stage, visits } from '../../contract/fixtures.ts'
import { storageChecks } from '../../contract/transaction-lifetime.ts'
import { verifyOutboxRecovery } from '../../contract/outbox-recovery.ts'
import { waitForLock } from '../../contract/postgres-lock.ts'
import { createReserve } from '@akariworks/reserve'
import { setup, storage, example } from './cms-fixture.mjs'

const p = await setup()
after(() => p.destroy())
const pool = p.db.pool
for (const mode of ['both', 'all']) {
  for (const [name, check] of storageChecks)
    test(mode + ' ' + name, () => check(storage(p, mode, randomUUID())))
  test(mode + ' recovery across two workers', () => {
    const scope = randomUUID()
    return verifyOutboxRecovery(scope, storage(p, mode, scope), storage(p, mode, scope))
  })
}
const input = { key: 'create', plan: visits([stage]) }
test('real version history, including updates and replay', async () => {
  for (const [mode, table] of [
    ['rc3', 'reserve'],
    ['both', 'reserve'],
    ['all', 'retain'],
  ]) {
    const {
      scope,
      workers: [api],
    } = await example(p, mode, 'rich')
    const r = await api.bookings.create(input)
    const confirmed = await api.bookings.confirm({ key: 'confirm', id: r.id, revision: 1 })
    await api.bookings.cancel({ key: 'cancel', id: r.id, revision: confirmed.revision })
    assert.deepEqual(await api.bookings.create(input), r)
    const { rows } = await pool.query(
      `SELECT version_body->>'status' AS status FROM _${table}_claims_v
        WHERE version_scope=$1 ORDER BY id`,
      [scope],
    )
    assert.deepEqual(
      rows.map((x) => x.status),
      ['pending', 'confirmed', 'cancelled'],
    )
    for (const [kind, count] of [
      ['commands', 3],
      ['events', 3],
      ['deliveries', 6],
    ]) {
      const {
        rows: [row],
      } = await pool.query(
        `SELECT count(*)::int AS n FROM _${table}_${kind}_v WHERE version_scope=$1`,
        [scope],
      )
      assert.equal(row.n, count)
    }
  }
})

test('custom delivery hook can abort the second write and all versions', async (t) => {
  const {
    scope,
    workers: [api],
  } = await example(p, 'both', 'rich')
  const hooks = p.collections['reserve-deliveries'].config.hooks
  let calls = 0
  const previous = hooks.beforeChange
  t.after(() => {
    hooks.beforeChange = previous
  })
  hooks.beforeChange = [
    ({ data }) => {
      if (++calls === 2) throw Error('delivery hook rejected')
      return data
    },
  ]
  await assert.rejects(api.bookings.create(input), /delivery hook rejected/)
  assert.equal(calls, 2)
  for (const name of ['claims', 'commands', 'events', 'allocations', 'deliveries']) {
    for (const [table, column] of [
      ['reserve_' + name, 'scope'],
      ['_reserve_' + name + '_v', 'version_scope'],
    ]) {
      const { rows } = await pool.query(`SELECT 1 FROM ${table} WHERE ${column}=$1`, [scope])
      assert.equal(rows.length, 0, table)
    }
  }
  hooks.beforeChange = previous
  assert.equal((await api.bookings.create(input)).status, 'pending')
})

test('live afterRead field hook can reject command replay', async (t) => {
  const {
    workers: [api],
  } = await example(p, 'both', 'rich')
  const original = await api.bookings.create(input)
  const field = p.collections['reserve-commands'].config.fields.find((f) => f.name === 'body')
  const hooks = field.hooks
  t.after(() => {
    field.hooks = hooks
  })
  field.hooks = {
    ...hooks,
    afterRead: [
      () => {
        throw Error('command hook rejected')
      },
    ],
  }
  await assert.rejects(api.bookings.create(input), /command hook rejected/)
  field.hooks = hooks
  assert.deepEqual(await api.bookings.create(input), original)
})

// Suspend the first independent checkout right before the actual Payload COMMIT.
for (const [a, b, buffer] of [
  ['days', 'both', 15],
  ['both', 'days', 45],
  ['rc3', 'both', 45],
  ['both', 'rc3', 45],
]) {
  test(`midnight ${a} / ${b}, buffer ${buffer}`, async (t) => {
    const seed = catalog()
    for (const s of seed.resources[0].schedules[0].recurringSlots) {
      s.startTime = '00:00'
      s.endTime = '23:59'
    }
    Object.assign(seed.services[1], { duration: 30, bufferTimeAfter: buffer })
    const {
      scope,
      workers: [first],
    } = await example(p, a, 'spread', seed)
    const second = createReserve({ clock, storage: (s) => storage(p, b, s) }).forRequest({
      scope,
      principal: 'second',
    })
    const entered = Promise.withResolvers(),
      release = Promise.withResolvers()
    const commit = p.db.commitTransaction.bind(p.db)
    let held = false
    t.mock.method(p.db, 'commitTransaction', async (id) => {
      if (!held) {
        held = true
        const {
          rows: [{ pid }],
        } = await p.db.sessions[id].db.execute(sql`SELECT pg_backend_pid() AS pid`)
        entered.resolve(pid)
        await release.promise
      }
      return commit(id)
    })
    const plan = (startTime) => visits([{ ...stage, service: 'other', startTime }])
    const hold = first.holds.create({ key: 'first', plan: plan('2032-01-05T23:15Z') })
    hold.catch(entered.reject)
    const blocker = await entered.promise
    const started = Promise.withResolvers()
    pool.once('acquire', (client) => started.resolve(client.processID))
    const pending = second.bookings.create({ key: 'second', plan: plan('2032-01-06T00:00Z') })
    pending.catch(started.reject)
    try {
      const waiter = await started.promise
      if (buffer === 15)
        await Promise.race([
          pending,
          sleep(5000, undefined, { ref: false }).then(() => assert.fail('unnecessary wait')),
        ])
      else
        await waitForLock(pool, pending, {
          waiter,
          blocker,
          operation: 'cross-day',
          advisory: a !== 'rc3' && b !== 'rc3',
        })
    } finally {
      release.resolve()
      await hold
    }
    if (buffer === 45) await assert.rejects(pending, { code: 'slot_taken' })
  })
}

// An existing RC3 worker acknowledges one job inside a host checkout.
// A concurrent new event must see the result only after the queue lock wait.
for (const rollback of [true, false]) {
  test('fresh queue heads after worker ' + (rollback ? 'rollback' : 'commit'), async () => {
    const {
      scope,
      workers: [api],
    } = await example(p, 'both', 'rich')
    const r = await api.bookings.create(input)
    const host = await localRequest(p)
    assert(await initTransaction(host))
    let pending
    try {
      const regular = storage(p, 'rc3', scope, host)
      assert.equal(storage(p, 'both', scope, host).singleCreate, undefined)
      const {
        rows: [{ pid: blocker }],
      } = await p.db.sessions[await host.transactionID].db.execute(
        sql`SELECT pg_backend_pid() AS pid`,
      )
      await regular.transaction(async (tx) => {
        const consumer = 'crm'
        await tx.lockKey('outbox', JSON.stringify([consumer, r.id]))
        const job = await tx.queueHead(consumer, r.id)
        await tx.setDelivery(JSON.stringify([scope, job.eventId, consumer]), {
          status: 'delivered',
          deliveredAt: clock(),
        })
      })
      const start = Promise.withResolvers()
      pool.once('acquire', (client) => start.resolve(client.processID))
      pending = api.bookings.confirm({ key: 'second', id: r.id, revision: 1 })
      pending.catch(start.reject)
      await waitForLock(pool, pending, {
        waiter: await start.promise,
        blocker,
        operation: 'append',
        advisory: true,
      })
      if (rollback) await killTransaction(host)
      else await commitTransaction(host)
      await pending
      await storage(p, 'rc3', scope).transaction(async (tx) => {
        const jobs = await tx.dueDeliveries(['mail', 'crm'], clock(), 10)
        assert.deepEqual(jobs.map((j) => [j.consumer, j.revision]).sort(), [
          ['crm', rollback ? 1 : 2],
          ['mail', 1],
        ])
        assert.equal((await tx.outboxStats('crm', clock())).blocked, rollback ? 1 : 0)
        assert.equal((await tx.outboxStats('mail', clock())).blocked, 1)
      })
    } finally {
      if (host.transactionID != null) await killTransaction(host)
      await pending?.catch(() => {})
    }
  })
}
