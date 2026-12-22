// Count statements in one checkout, independently of local database latency.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { createReserve } from '@akariworks/reserve'
import { type Storage } from '@akariworks/reserve/storage'
import { type Receipt } from '@akariworks/reserve-contracts'
import { createPayloadStorage } from '@akariworks/reserve-payload'
import { createPostgresStorage, installPostgres } from '@akariworks/reserve-postgres'
import { catalog, clock, stage, visits } from './fixtures.js'
import { pg, start } from './payload.js'

if (!pg) throw Error('A fresh disposable RESERVE_TEST_PG database is required')
const payload = await start()
const pool = new Pool({ connectionString: pg })

function counter(pool: Pool) {
  const clients = new WeakSet()
  let calls = 0
  pool.on('acquire', (client) => {
    if (clients.has(client)) return
    clients.add(client)
    client.query = new Proxy(client.query, {
      apply(query, receiver, args) {
        const [statement] = args
        const sql = typeof statement === 'string' ? statement : statement.text
        if (/reserve_core\.catalog|reserve_(resources|services)\b/i.test(sql)) calls++
        return Reflect.apply(query, receiver, args)
      },
    })
  })
  return () => calls
}

async function measure(adapter: string, storage: (scope: string) => Storage, count: () => number) {
  const scope = randomUUID()
  const reserve = createReserve({ storage, clock })
  await reserve.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog())
  const { bookings } = reserve.forRequest({ scope, principal: 'customer' })
  const input = { key: 'create', plan: visits([stage]) }
  const metrics = { create: 0, replay: 0, move: 0, cancel: 0 }
  async function run(name: keyof typeof metrics, work: () => Promise<Receipt>) {
    const before = count()
    const result = await work()
    metrics[name] = count() - before
    return result
  }
  const receipt = await run('create', () => bookings.create(input))
  assert.equal(receipt.status, 'pending')
  assert.deepEqual(await run('replay', () => bookings.create(input)), receipt)
  const moved = await run('move', () =>
    bookings.reschedule({
      id: receipt.id,
      revision: receipt.revision,
      key: 'move',
      startTime: '2032-01-05T12:00Z',
    }),
  )
  const cancelled = await run('cancel', () =>
    bookings.cancel({
      id: moved.id,
      revision: moved.revision,
      key: 'cancel',
    }),
  )
  assert.equal(cancelled.status, 'cancelled')
  console.log('CATALOG_SQL', JSON.stringify({ adapter, ...metrics }))
  assert.equal(metrics.replay, 0)
  assert.ok(metrics.create > 0 && metrics.move > 0 && metrics.cancel > 0)
  if (process.env.RESERVE_CHECK_CATALOG_SQL === '1') {
    const reads = adapter === 'native' ? 2 : 3
    assert.deepEqual(metrics, { create: reads, replay: 0, move: reads, cancel: 1 })
  }
}

try {
  await installPostgres(pool)
  await measure('native', (scope) => createPostgresStorage(pool, { scope }), counter(pool))
  const count = counter(payload.db.pool)
  for (const layout of ['embedded', 'indexed'] as const) {
    await measure(layout, (scope) => createPayloadStorage(payload, { scope, layout }), count)
  }
} finally {
  await pool.end()
  await payload.destroy()
}
