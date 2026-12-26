import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createConnection, createServer } from 'node:net'
import type { TestContext } from 'node:test'
import { Pool } from 'pg'
import { once } from 'node:events'
import { createReserve } from '@akariworks/reserve'
import { createPostgresStorage, withPostgresScope, withPostgresTransaction } from '@akariworks/reserve-postgres'
import { catalog, clock, stage, visits } from './fixtures.ts'

// Only called by postgres.test.js after it checks the disposable local URL.
export async function testPostgresFaults(t: TestContext, pool: Pool, url: string) {
  const storage = (scope: string) => createPostgresStorage(pool, { scope })
  const config = { clock, storage, outbox: ['mail'] }
  const reserve = createReserve(config)
  async function setup() {
    const scope = randomUUID()
    await reserve.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog())
    return { scope, principal: 'customer' }
  }
  async function counts(scope: string, count: number) {
    // All scenarios use one independent allocation and one job per creation.
    for (const table of ['claims', 'commands', 'events', 'allocations', 'deliveries']) {
      const { rows } = await pool.query(
        'SELECT count(*)::int AS n FROM reserve_core.' + table + ' WHERE scope=$1',
        [scope],
      )
      assert.equal(rows[0].n, count, table)
    }
  }
  function input(key: string, resource = 'staff0', hour = '09') {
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

  await t.test('a timed-out burst can replay across pools without duplicating appointments or jobs', async t => {
    const request = await setup()
    const blocked = new Pool({ connectionString: url, max: 1, connectionTimeoutMillis: 1000 })
    t.after(() => blocked.end())
    const attempts = Array.from({ length: 100 }, (_, i) =>
      input('burst-' + i % 8, 'staff0', String(9 + i % 8).padStart(2, '0')))
    const statuses: string[] = []
    function apiFor(db: Pool) {
      return createReserve({ ...config, storage: scope => createPostgresStorage(db, {
        scope, locking: 'resource-time', onTransaction: event => statuses.push(event.status),
      }) }).forRequest(request)
    }
    const primary = apiFor(blocked)
    const held = await blocked.connect()
    try {
      await Promise.all(attempts.map(book => assert.rejects(primary.bookings.create(book), /timeout/i)))
      assert.deepEqual(statuses, Array(100).fill('not_started'))
      await counts(request.scope, 0)
    } finally {
      held.release()
    }
    const fallback = apiFor(pool)
    const receipts = await Promise.all(attempts.map(book => fallback.bookings.create(book)))
    assert.equal(new Set(receipts.map(r => r.id)).size, 8)
    for (const [i, receipt] of receipts.entries()) assert.deepEqual(receipt, receipts[i % 8])
    assert.deepEqual(await primary.bookings.create(attempts[0]), receipts[0])
    await counts(request.scope, 8)
  })

  await t.test('scoped SQL and booking share rollback, replay and committed state', async () => {
    const request = await setup()
    const book = input('scoped')
    const attempt = (abort: boolean) => withPostgresScope(pool, async tx => {
      const receipt = await reserve.inTransaction(tx).forRequest(request).bookings.create(book)
      const { rows } = await tx.query<{ ref: string }>(
        'SELECT ref FROM reserve_core.claims WHERE scope=$1', [request.scope],
      )
      assert.deepEqual(rows, [{ ref: receipt.id }])
      if (abort) await assert.rejects(tx.query('SELECT 1 / 0'), { code: '22012' })
      return receipt
    })
    const failed = await attempt(true)
    assert.equal(failed.status, 'rolled_back')
    assert.equal((failed.cause as { code: string }).code, '22012')
    await counts(request.scope, 0)
    const saved = await attempt(false)
    assert.equal(saved.status, 'committed')
    assert.deepEqual(await attempt(false), saved)
    await counts(request.scope, 1)
  })

  await t.test('a caught host SQL failure cannot turn a rolled-back booking into success', async () => {
    const request = await setup()
    const book = input('aborted')
    await assert.rejects(withPostgresTransaction(pool, async tx => {
      const receipt = await reserve.inTransaction(tx).forRequest(request).bookings.create(book)
      // The host catches the statement error. PostgreSQL answers COMMIT with ROLLBACK.
      await assert.rejects(tx.client.query('SELECT 1 / 0'), { code: '22012' })
      return receipt
    }), { code: 'transaction_lost', status: 503 })
    await counts(request.scope, 0)
    await reserve.forRequest(request).bookings.create(book)
    await counts(request.scope, 1)
  })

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

  for (const mode of ['legacy', 'scoped']) for (const cut of ['request', 'response'] as const) {
    await t.test(mode + ' TCP disconnect on COMMIT ' + cut, async () => {
      const request = await setup()
      const book = input('ambiguous')
      const target = new URL(url)
      const host = '127.0.0.1'
      const port = Number(target.port || 5432)
      let interrupted = false
      let arm: (() => void) | undefined
      // Forward one local session until the final awaited write has returned.
      // Drop the next bytes in one direction, even if a frame is fragmented.
      const relay = createServer(client => {
        const db = createConnection({ host, port })
        function close() {
          db.destroy()
          client.destroy()
        }
        client.on('error', close).on('close', close)
        db.on('error', close).on('close', close)
        client.pipe(db).pipe(client)
        arm = () => {
          const source = cut === 'request' ? client : db
          source.unpipe()
          source.once('data', () => {
            interrupted = true
            close()
          })
          source.resume()
        }
      })
      relay.listen(0, host)
      await once(relay, 'listening')
      const address = relay.address()
      assert.ok(address && typeof address === 'object')
      target.port = String(address.port)
      const isolated = new Pool({ connectionString: target.href, max: 1, query_timeout: 5000 })
      const api = reserve.forRequest(request)
      let receipt: Awaited<ReturnType<typeof api.bookings.create>> | undefined
      try {
        const work = async (tx: Pick<typeof config, 'storage'>) => {
          receipt = await reserve.inTransaction(tx).forRequest(request).bookings.create(book)
          assert.ok(arm)
          arm()
        }
        if (mode === 'legacy') {
          await assert.rejects(withPostgresTransaction(isolated, work), /connection terminated|ECONNRESET/i)
        } else {
          const outcome = await withPostgresScope(isolated, work)
          assert.equal(outcome.status, 'unknown')
          assert.match(String(outcome.cause), /connection terminated|ECONNRESET/i)
        }
        assert.ok(interrupted)
        assert.equal(isolated.totalCount, 0)
      } finally {
        await isolated.end()
        await new Promise<void>(resolve => relay.close(() => resolve()))
      }
      await counts(request.scope, cut === 'response' ? 1 : 0)
      const saved = await storage(request.scope).transaction(tx => tx.command(request.principal, book.key))
      assert.deepEqual(saved?.receipt, cut === 'response' ? receipt : undefined)
      // A worker can observe a committed event before the caller knows the outcome.
      const sent: string[] = []
      const worker = createReserve({
        ...config,
        plugins: [{ name: 'notice', consumers: [{
          name: 'mail',
          deliver(event) { sent.push(event.id) },
        }] }],
      })
      async function poll(delivered: number) {
        assert.deepEqual(await worker.outbox.drainOutbox!({ scope: request.scope }), {
          delivered, skipped: 0, failures: [],
        })
      }
      await poll(cut === 'response' ? 1 : 0)
      const retry = await api.bookings.create(book)
      if (cut === 'response') assert.deepEqual(retry, receipt)
      await poll(cut === 'request' ? 1 : 0)
      assert.deepEqual(await api.bookings.create(book), retry)
      await assert.rejects(api.bookings.create(input(book.key, 'staff1')), { code: 'key_reused' })
      await poll(0)
      assert.deepEqual(sent, [retry.id])
      assert.equal((await worker.outbox.inspectOutbox({ scope: request.scope, consumer: 'mail' })).pending, 0)
      await counts(request.scope, 1)
    })
  }

  await t.test(
    'opposite host lock order aborts one checkout and a whole-transaction retry succeeds',
    async () => {
      const request = await setup()
      const ready = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
      const checkout = (i: number, overlap: boolean) =>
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
      const failure = results[loser]
      assert.equal(failure.status, 'rejected')
      assert.equal(failure.reason.code, '40P01')
      assert.equal(results[1 - loser].status, 'fulfilled')
      await counts(request.scope, 2)
      const recovered = await checkout(loser, false)
      assert.deepEqual(await checkout(loser, false), recovered)
      await counts(request.scope, 4)
    },
  )
}
