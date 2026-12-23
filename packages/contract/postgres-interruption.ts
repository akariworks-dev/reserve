// Run each phase as a separate process against the same disposable database.
// The first two phases deliberately exit before the normal cleanup handlers.
import assert from 'node:assert/strict'
import { writeSync } from 'node:fs'
import { Pool } from 'pg'
import { createReserve } from '@akariworks/reserve'
import { createPostgresStorage, installPostgres, withPostgresTransaction } from '@akariworks/reserve-postgres'
import { catalog, clock, stage, visits } from './fixtures.ts'

const [, , phase, scope, delivered] = process.argv
const db = new URL(process.env.RESERVE_TEST_PG ?? '')
assert.equal(db.protocol, 'postgres:')
assert.equal(db.hostname, '127.0.0.1')
assert.equal(db.pathname, '/reserve_contract')
assert.equal(db.search, '')
assert.match(scope, /^[a-f0-9-]{36}$/)
const pool = new Pool({ connectionString: db.href })
const store = createPostgresStorage(pool, { scope })
const context = { scope, principal: 'customer' }
const input = { key: 'checkout', plan: visits([stage]) }
let now = clock()
const attempts: string[] = []
const reserve = createReserve({
  storage: () => store, clock: () => now, outbox: ['mail'], delivery: { leaseMs: 100 },
  plugins: [{ name: 'notice', consumers: [{
    name: 'mail',
    deliver(_, { deliveryId }) {
      if (phase === 'deliver') {
        // The parent records this external effect. No acknowledgment is sent.
        writeSync(1, deliveryId + '\n')
        process.exit(82)
      }
      attempts.push(deliveryId)
    },
  }] }],
})

async function counts(expected: number) {
  for (const table of ['claims', 'commands', 'events', 'deliveries']) {
    const result = await pool.query('SELECT 1 FROM reserve_core.' + table + ' WHERE scope=$1', [scope])
    assert.equal(result.rowCount, expected, table)
  }
}

try {
  if (phase === 'write') {
    await installPostgres(pool)
    await counts(0)
    await reserve.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog())
    await withPostgresTransaction(pool, async tx => {
      await reserve.inTransaction(tx).forRequest(context).bookings.create(input)
      process.exit(81)
    })
  } else if (phase === 'deliver') {
    await counts(0)
    assert.deepEqual(await store.busy(['staff0'], now, Date.parse('2032-01-06T00:00Z'), now), [])
    await reserve.forRequest(context).bookings.create(input)
    await counts(1)
    await reserve.outbox.drainOutbox!({ scope })
    assert.fail('Expected a delivery')
  } else {
    assert.equal(phase, 'recover')
    assert.ok(delivered)
    await counts(1)
    const saved = await store.transaction(tx => tx.command(context.principal, input.key))
    assert.ok(saved)
    assert.deepEqual(await reserve.forRequest(context).bookings.create(input), saved.receipt)
    now += 99
    assert.equal((await reserve.outbox.drainOutbox!({ scope })).delivered, 0)
    now++
    assert.equal((await reserve.outbox.drainOutbox!({ scope })).delivered, 1)
    assert.deepEqual(attempts, [delivered])
    assert.equal((await reserve.outbox.inspectOutbox({ scope, consumer: 'mail' })).pending, 0)
    await counts(1)
    console.log('Rollback, receipt replay, lease boundary and stable delivery ID verified')
  }
} finally {
  await pool.end()
}
