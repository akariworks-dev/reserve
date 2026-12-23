import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { Pool } from 'pg'
import { verifyKeys } from './keys.mjs'
import { catalog, clock, visits } from '../../contract/fixtures.ts'
import { waitForLock } from '../../contract/postgres-lock.ts'

const days = process.argv[2] === 'days'
const standalone = process.argv[2] === 'standalone'
assert.ok(days || standalone || process.argv[2] === 'row')
const connectionString = process.env.RESERVE_TEST_PG
const url = new URL(connectionString)
assert.equal(url.hostname, '127.0.0.1')
assert.equal(url.pathname, '/reserve_contract')
assert.equal(url.search, '')
if (days) await import('./hook.mjs')
const { createReserve } = await import('@akariworks/reserve')
const { createReserveFactory } = await import('@akariworks/reserve/adapter')
const { installPostgres, withPostgresTransaction, createPostgresStorage } =
  await import('@akariworks/reserve-postgres')

test('UTC bucket coverage, order, deduplication and fallback', verifyKeys)

test(process.argv[2], async (t) => {
  const pool = new Pool({ connectionString, max: 6, statement_timeout: 8000 })
  t.after(() => pool.end())
  await installPostgres(pool)
  const storage = (scope) => createPostgresStorage(pool, { scope, locking: days || standalone ? 'resource-day' : 'resource' })
  const provision = createReserveFactory({ clock })
  const at = (day, time = '10:00') => '2032-01-0' + day + 'T' + time + ':00Z'
  const book = (key, startTime, resource = 'staff0', service = 'other') => ({
    key,
    plan: visits([{ service, resource, startTime }]),
  })
  const a = book('a', at(5))
  const b = book('b', at(6))

  async function race(
    name,
    {
      first = a,
      second = b,
      blocks = true,
      error,
      abort,
      replay,
      quota,
      edit,
      seed = catalog(),
      secondZone = 'UTC',
      hold = false,
    } = {},
  ) {
    await t.test(name, async () => {
      const scope = randomUUID()
      const reserve = createReserve({
        storage,
        clock,
        constraints: quota ? { maxActivePerOwner: 1 } : {},
      })
      const admin = { scope, grants: { manageCatalog: true } }
      const request = { scope, principal: 'customer' }
      await reserve.forAdmin(admin).catalog.apply(seed)
      const started = Promise.withResolvers()
      const rollback = Error('forced rollback')
      let pending, receipt
      try {
        await withPostgresTransaction(pool, async (host) => {
          const api = reserve.inTransaction(host).forRequest(request)
          receipt = await (hold ? api.holds : api.bookings).create(first)
          pending = withPostgresTransaction(pool, async (tx) => {
            await tx.client.query("SET LOCAL lock_timeout='6s'")
            started.resolve(tx.client.processID)
            const joined = reserve.inTransaction(tx)
            if (edit === 'schedule')
              return provision(tx.storage).forAdmin(admin).schedules.replace({
                resourceId: 'staff0',
                schedules: seed.resources[0].schedules,
                revision: 0,
              })
            if (edit === 'service')
              return provision(tx.storage).forAdmin(admin).catalog.apply({
                resources: [],
                services: [{ ...seed.services[1], duration: 30 }],
              })
            if (edit === 'whole')
              return tx.storage(scope).transaction((w) => w.lock(['staff0'], ['other']))
            return joined.forRequest({ ...request, timezone: secondZone }).bookings.create(second)
          })
          pending.catch((e) => started.reject(e))
          const waiter = await started.promise
          if (blocks) {
            await waitForLock(host.client, pending, {
              waiter,
              blocker: host.client.processID,
              operation: name,
              advisory: days && !edit,
            })
          } else {
            // A successful response while the first transaction is open proves concurrency.
            await pending
          }
          if (abort) throw rollback
        })
      } catch (e) {
        if (!abort || e !== rollback) {
          await pending?.catch(() => {})
          throw e
        }
      }
      if (error) await assert.rejects(pending, { code: error })
      else if (replay) assert.deepEqual(await pending, receipt)
      else await pending
      const count = (abort ? 0 : 1) + (edit || error || replay ? 0 : 1)
      for (const table of ['claims', 'commands', 'events']) {
        const { rowCount } = await pool.query(
          'SELECT 1 FROM reserve_core.' + table + ' WHERE scope=$1',
          [scope],
        )
        assert.equal(rowCount, count, table)
      }
      const { rows } = await pool.query(
        'SELECT claim FROM reserve_core.allocations WHERE scope=$1',
        [scope],
      )
      assert.equal(new Set(rows.map((r) => r.claim)).size, count)
    })
  }
  await race('different UTC days on the same resource', { blocks: !days })
  await race('different hours on the same UTC day', { second: book('b', at(5, '12:00')) })
  await race('last unit after commit', { second: { ...a, key: 'b' }, error: 'slot_taken' })
  await race('last unit after rollback', { second: { ...a, key: 'b' }, abort: true })
  await race('hold and booking in different timezones', {
    hold: true,
    secondZone: 'Europe/Warsaw',
    second: { ...a, key: 'b' },
    error: 'slot_taken',
  })
  await race('same command replays', { second: a, replay: true })
  await race('owner quota across days and staff', {
    quota: true,
    second: book('b', at(6), 'staff1'),
    error: 'owner_limit',
  })
  await race('shared required pool', {
    first: book('a', at(5), 'staff0', 'visit'),
    second: book('b', at(5), 'staff1', 'visit'),
    error: 'slot_taken',
  })
  const weighted = catalog()
  Object.assign(weighted.resources[0], { quantity: 3, capacityMode: 'per-guest' })
  const group = book('group', at(5))
  group.plan.steps[0].guestCount = 2
  await race('three units fit two guests and one guest', {
    seed: weighted,
    first: group,
    second: a,
  })
  await race('three units reject two groups of two', {
    seed: weighted,
    first: group,
    second: { ...group, key: 'group2' },
    error: 'slot_taken',
  })
  await race('schedule update', { edit: 'schedule' })
  await race('service update', { edit: 'service' })
  await race('whole-resource writer', { edit: 'whole' })
  await t.test('joined create followed by cancel while another booking waits', async () => {
    const scope = randomUUID()
    const reserve = createReserve({ storage, clock })
    const request = { scope, principal: 'customer' }
    await reserve.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog())
    const started = Promise.withResolvers()
    let second
    const first = withPostgresTransaction(pool, async (host) => {
      const { bookings } = reserve.inTransaction(host).forRequest(request)
      const { id, revision } = await bookings.create(a)
      second = withPostgresTransaction(pool, async (other) => {
        started.resolve(other.client.processID)
        return reserve
          .inTransaction(other)
          .forRequest(request)
          .bookings.create({ ...a, key: 'second' })
      })
      second.catch((e) => started.reject(e))
      await waitForLock(host.client, second, {
        waiter: await started.promise,
        blocker: host.client.processID,
        operation: 'upgrade',
        advisory: days,
      })
      return bookings.cancel({ id, revision, key: 'cancel' })
    })
    const firstResult = await first.catch((e) => e)
    assert.ok(second)
    const secondResult = await second.catch((e) => e)
    const errors = [firstResult, secondResult].filter((r) => r instanceof Error)
    // The unrestricted variant intentionally reproduces an upgrade deadlock.
    assert.deepEqual(
      errors.map((e) => e.code),
      days ? ['40P01'] : [],
    )
    const { rows } = await pool.query(
      'SELECT count(*)::int AS n FROM reserve_core.allocations WHERE scope=$1',
      [scope],
    )
    assert.equal(rows[0].n, secondResult instanceof Error ? 0 : 1)
  })

  for (const sameDay of [false, true]) {
    await t.test(
      'standalone bookings on ' + (sameDay ? 'the same day' : 'different days'),
      async () => {
        const scope = randomUUID()
        const reserve = createReserve({ storage, clock })
        await reserve.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog())
        const api = reserve.forRequest({ scope, principal: 'customer' })
        const entered = Promise.withResolvers()
        const release = Promise.withResolvers()
        // Hold the first checkout immediately before COMMIT without changing the engine binding.
        pool.once('acquire', (client) => {
          const original = client.query
          client.query = function (sql, ...params) {
            if (sql !== 'COMMIT') return original.call(this, sql, ...params)
            client.query = original
            entered.resolve(client.processID)
            return release.promise.then(() => original.call(client, sql, ...params))
          }
        })
        const first = api.bookings.create(a)
        first.catch((e) => entered.reject(e))
        const blocker = await entered.promise
        const started = Promise.withResolvers()
        pool.once('acquire', (client) => started.resolve(client.processID))
        const second = api.bookings.create(sameDay ? { ...a, key: 'other' } : b)
        second.catch((e) => started.reject(e))
        try {
          const waiter = await started.promise
          if (sameDay || (!days && !standalone)) {
            await waitForLock(pool, second, {
              waiter,
              blocker,
              operation: 'standalone',
              advisory: days || standalone,
            })
          } else await second
        } finally {
          release.resolve()
          await first
        }
        if (sameDay) await assert.rejects(second, { code: 'slot_taken' })
        else await second
      },
    )
  }
  const seed = catalog()
  for (const shift of seed.resources[0].schedules[0].recurringSlots) {
    shift.startTime = '00:00'
    shift.endTime = '23:59'
  }
  seed.services[1].duration = 30
  seed.services[1].bufferTimeAfter = 15
  await race('buffer ends exactly at UTC midnight', {
    seed,
    first: book('a', at(5, '23:15')),
    second: book('b', at(6, '00:00')),
    blocks: !days,
  })
  seed.services[1].bufferTimeAfter = 45
  await race('cleanup buffer crosses UTC midnight', {
    seed,
    first: book('a', at(5, '23:15')),
    second: book('b', at(6, '00:15')),
    error: 'slot_taken',
  })
})
