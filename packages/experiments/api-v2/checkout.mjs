// Run inside the packed consumer against the exact example from README.md.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { Pool } from 'pg'
import { createReserve } from '@akariworks/reserve'
import { createPostgresStorage } from '@akariworks/reserve-postgres'
import { bookingWindowPolicy } from '@akariworks/reserve/extensions'
import { catalog, clock, stage } from '../../contract/fixtures.js'
import { installTestPostgres } from '../../contract/postgres-setup.ts'
import { checkout } from './example.ts'

const url = process.env.RESERVE_TEST_PG
test('documented checkout commits once and returns the original receipt on retry', { skip: !url }, async t => {
  const pool = new Pool({ connectionString: url })
  t.after(() => pool.end())
  await installTestPostgres(pool)
  const scope = randomUUID()
  await pool.query(readFileSync(new URL('./orders.sql', import.meta.url), 'utf8'))
  const contexts = []
  const deliveries = []
  const reserve = createReserve({
    storage: scope => createPostgresStorage(pool, { scope }), clock,
    settings: { holdMs: 300000, pendingMs: 120000 },
    outbox: ['orders'],
    policies: { booking: [bookingWindowPolicy({ minimumNoticeMinutes: 30 })] },
    plugins: [
      { name: 'probe', policies: {
        booking: [{ code: 'capture', allows(context) {
          contexts.push(context)
          return true
        } }],
      } },
      { name: 'delivery', consumers: [{ name: 'orders', deliver(event) { deliveries.push(event) } }] },
    ],
  })
  await reserve.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog())
  const book = checkout(pool, reserve.inTransaction)
  const run = () => book(scope, 'customer', 'purchase', stage.startTime)
  const orders = async () => (await pool.query(
    'SELECT booking FROM checkout_orders WHERE scope=$1', [scope])).rows

  // A pre-existing host order without a matching command must fence new writes.
  await pool.query("INSERT INTO checkout_orders VALUES ($1,'customer','purchase','prior')", [scope])
  await assert.rejects(run(), /already bound/)
  assert.deepEqual(await orders(), [{ booking: 'prior' }])
  for (const table of ['commands', 'claims', 'allocations', 'events', 'deliveries']) {
    assert.equal((await pool.query('SELECT 1 FROM reserve_core.' + table + ' WHERE scope=$1', [scope])).rowCount, 0, table)
  }
  await pool.query('DELETE FROM checkout_orders WHERE scope=$1', [scope])
  contexts.length = 0
  const [receipt, duplicate] = await Promise.all([run(), run()])
  assert.deepEqual(duplicate, receipt)
  assert.equal(receipt.expiresAt, clock() + 120000)
  assert.ok(contexts.length)
  for (const context of contexts) {
    assert.deepEqual(Object.keys(context).sort(), ['allocations', 'nowMs', 'steps', 'timeZone'])
    assert.ok([context, context.steps, context.allocations, ...context.steps,
      ...context.allocations, context.steps[0].resourceIds].every(Object.isFrozen))
  }
  contexts.length = 0
  assert.deepEqual(await run(), receipt)
  await assert.rejects(book(scope, 'customer', 'purchase', '2032-01-05T11:00:00.000Z'), { code: 'key_reused' })
  assert.equal(contexts.length, 0)
  assert.deepEqual(await orders(), [{ booking: receipt.id }])
  const api = reserve.forRequest({ scope, principal: 'customer' })
  assert.equal((await api.bookings.get({ id: receipt.id })).status, 'pending')
  assert.equal(deliveries.length, 0)
  await reserve.outbox.drainOutbox({ scope })
  assert.equal(deliveries.length, 1)
})
