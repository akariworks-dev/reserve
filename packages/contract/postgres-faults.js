import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createReserve } from '@akariworks/reserve'
import { createPostgresStorage, withPostgresTransaction } from '@akariworks/reserve-postgres'
import { catalog, clock, stage, visits } from './fixtures.js'

// Only called by postgres.test.js after it checks the disposable local URL.
export async function testPostgresFaults(t, pool) {
  const storage = (scope) => createPostgresStorage(pool, { scope })
  const config = { clock, storage, outbox: ['mail'] }
  const reserve = createReserve(config)
  async function setup() {
    const scope = randomUUID()
    await reserve.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog())
    return { scope, principal: 'customer' }
  }
  async function counts(scope, count) {
    // All scenarios use one independent allocation and one job per creation.
    for (const table of ['claims', 'commands', 'events', 'allocations', 'deliveries']) {
      const { rows } = await pool.query(
        'SELECT count(*)::int AS n FROM reserve_core.' + table + ' WHERE scope=$1',
        [scope],
      )
      assert.equal(rows[0].n, count, table)
    }
  }
  function input(key, resource = 'staff0', hour = '09') {
    return {
      key,
      plan: visits([
        {
          ...stage,
          service: 'other',
          resource,
          startTime: stage.startTime.replace('T09:', 'T' + hour + ':'),
        },
      ]),
    }
  }

  await t.test(
    'a dropped connection rolls back the complete checkout and its key can be retried',
    async () => {
      const request = await setup()
      const book = input('disconnect')
      let bound
      await assert.rejects(
        withPostgresTransaction(pool, async ({ client, storage }) => {
          bound = createReserve({ ...config, storage }).forRequest(request)
          await bound.bookings.create(book)
          const {
            rows: [{ pid }],
          } = await client.query('SELECT pg_backend_pid() AS pid')
          // Terminate only this test's own checked-out backend, between statements.
          const lost = once(client, 'error', { signal: AbortSignal.timeout(5000) })
          const { rows } = await pool.query('SELECT pg_terminate_backend($1) AS stopped', [pid])
          assert.equal(rows[0].stopped, true)
          const [error] = await lost
          assert.equal(error.code, '57P01')
          await assert.rejects(
            bound.availability.search({
              serviceId: 'other',
              resources: { anyOf: ['staff0'] },
              range: { from: '2032-01-05', to: '2032-01-06' },
            }),
            { code: 'transaction_lost' },
          )
        }),
        { code: '57P01' },
      )
      await counts(request.scope, 0)
      const api = reserve.forRequest(request)
      const receipt = await api.bookings.create(book)
      assert.deepEqual(await api.bookings.create(book), receipt)
      await counts(request.scope, 1)
    },
  )

  await t.test(
    'a lost acknowledgment after real COMMIT replays the persisted receipt',
    async () => {
      const request = await setup()
      const book = input('ambiguous')
      let receipt
      const lost = Error('response lost after commit')
      // Suppress only the successful COMMIT response. The database is real.
      const fault = {
        async connect() {
          const client = await pool.connect()
          return {
            on: client.on.bind(client),
            removeListener: client.removeListener.bind(client),
            release: client.release.bind(client),
            async query(...args) {
              const result = await client.query(...args)
              if (result.command === 'COMMIT') throw lost
              return result
            },
          }
        },
      }
      await assert.rejects(
        withPostgresTransaction(fault, async ({ storage }) => {
          receipt = await createReserve({ ...config, storage })
            .forRequest(request)
            .bookings.create(book)
        }),
        (error) => error === lost,
      )
      await counts(request.scope, 1)
      const api = reserve.forRequest(request)
      assert.deepEqual(await api.bookings.create(book), receipt)
      await assert.rejects(api.bookings.create(input(book.key, 'staff1')), { code: 'key_reused' })
      await counts(request.scope, 1)
    },
  )

  await t.test(
    'opposite host lock order aborts one checkout and a whole-transaction retry succeeds',
    async () => {
      const request = await setup()
      const ready = [Promise.withResolvers(), Promise.withResolvers()]
      const checkout = (i, overlap) =>
        withPostgresTransaction(pool, async ({ client, storage }) => {
          await client.query("SET LOCAL lock_timeout='8s'")
          const { bookings } = createReserve({ ...config, storage }).forRequest(request)
          // Each individual command has a valid lock order. Two multi-command
          // host transactions deliberately choose the rooms in opposite order.
          const first = await bookings.create(input(i + '-one', 'staff' + i))
          if (overlap) {
            ready[i].resolve()
            await ready[1 - i].promise
          }
          const second = await bookings.create(input(i + '-two', 'staff' + (1 - i), '11'))
          return [first, second]
        })
      const results = await Promise.allSettled(
        [0, 1].map((i) => checkout(i, true).finally(() => ready[i].resolve())),
      )
      const loser = results.findIndex((r) => r.status === 'rejected')
      assert.notEqual(loser, -1)
      assert.equal(results[loser].reason.code, '40P01')
      assert.equal(results[1 - loser].status, 'fulfilled')
      await counts(request.scope, 2)
      const recovered = await checkout(loser, false)
      assert.deepEqual(await checkout(loser, false), recovered)
      await counts(request.scope, 4)
    },
  )

  await t.test(
    'worker restart after delivery but before acknowledgment preserves order and deduplication keys',
    async () => {
      const request = await setup()
      const { scope } = request
      const api = reserve.forRequest(request)
      const { id, revision } = await api.bookings.create(input('create'))
      await api.bookings.confirm({ id, revision, key: 'confirm' })
      let now = clock()
      const attempts = []
      const effects = new Set()
      const worker = (store) =>
        createReserve({
          storage: () => store,
          clock: () => now,
          delivery: { leaseMs: 100 },
          plugins: [
            {
              name: 'notify',
              consumers: [
                {
                  name: 'mail',
                  deliver(event, { deliveryId }) {
                    attempts.push([event.revision, deliveryId])
                    effects.add(deliveryId)
                  },
                },
              ],
            },
          ],
        })
      const store = storage(scope)
      const crash = Error('acknowledgment transaction aborted')
      const broken = worker({
        ...store,
        transaction: (run) =>
          store.transaction(async (tx) => {
            let ack = false
            const result = await run({
              ...tx,
              async setDelivery(key, state) {
                await tx.setDelivery(key, state)
                if (state.status === 'delivered') ack = true
              },
            })
            if (ack) throw crash
            return result
          }),
      })
      const report = await broken.drainOutbox({ scope })
      assert.equal(report.failures[0].error, crash)
      const restarted = worker(storage(scope))
      const health = () => restarted.inspectOutbox({ scope, consumer: 'mail' })
      assert.equal((await health()).blocked, 1)
      now += 99
      assert.equal((await restarted.drainOutbox({ scope })).delivered, 0)
      now++
      for (let i = 0; i < 2; i++) {
        assert.equal((await restarted.drainOutbox({ scope })).delivered, 1)
      }
      assert.deepEqual(
        attempts.map(([revision]) => revision),
        [1, 1, 2],
      )
      assert.equal(attempts[0][1], attempts[1][1])
      assert.equal(effects.size, 2)
      assert.equal((await health()).pending, 0)
    },
  )
}
