import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import { Pool } from 'pg'
import { createReserve } from '@akariworks/reserve'
import { type Storage } from '@akariworks/reserve/storage'
import { createPostgresStorage, withPostgresTransaction } from '@akariworks/reserve-postgres'
import { catalog, clock, stage } from './fixtures.js'
import { waitForLock } from './postgres-lock.ts'
import { parallel } from './planning-fixture.ts'

async function checkout(store: Storage, scope: string, principal: string, offset: number) {
  const api = createReserve({ storage: () => store, clock }).forRequest({ scope, principal })
  const [offer] = await api.availability.findPlans({
    ...parallel, limit: 1,
    steps: parallel.steps.map((step, index) => ({
      ...step, resources: { allOf: ['staff' + (offset + index)] },
    })),
  })
  assert.equal(offer.startTime, stage.startTime)
  return api.bookings.create({ key: 'checkout', plan: offer.plan })
}

// Each team needs two units. Only the mandatory pool is shared.
export async function raceSharedPool(pool: Pool, rollback: boolean) {
  const scope = randomUUID()
  const seed = catalog(4)
  seed.resources[4].quantity = 3
  const store = createPostgresStorage(pool, { scope })
  const reserve = createReserve({ storage: () => store, clock })
  await reserve.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(seed)
  const abort = new Error('host rollback')
  const run = promisify(execFile)
  let child: Promise<unknown> | undefined
  try {
    await withPostgresTransaction(pool, async ({ client, storage }) => {
      await checkout(storage(scope), scope, 'first', 0)
      const { rows: [host] } = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
      child = run(process.execPath, [import.meta.filename, scope, rollback ? 'rollback' : 'commit'],
        { timeout: 20000 })
      await waitForLock(pool, child, {
        application: scope, blocker: host.pid, operation: 'shared pool checkout',
      })
      if (rollback) throw abort
    })
  } catch (error) {
    if (error !== abort) {
      // A child expecting commit may also fail after the host rolls back.
      await child?.catch(() => {})
      throw error
    }
  }
  await child
  const { rows } = await pool.query(
    "SELECT body->>'actor' AS actor FROM reserve_core.claims WHERE scope=$1", [scope],
  )
  assert.deepEqual(rows, [{ actor: rollback ? 'second' : 'first' }])
  const allocations = await store.busy(['pool'], clock(), Date.parse(parallel.range.to), clock())
  assert.deepEqual(allocations.map(row => row.units), [1, 1])
}

if (import.meta.main) {
  const [, , scope, outcome] = process.argv
  const connectionString = process.env.RESERVE_TEST_PG
  assert(connectionString && scope && ['commit', 'rollback'].includes(outcome))
  const url = new URL(connectionString)
  assert.equal(url.hostname, '127.0.0.1')
  assert.equal(url.pathname, '/reserve_contract')
  assert.equal(url.search, '')
  const pool = new Pool({ connectionString, application_name: scope, max: 1 })
  try {
    const attempt = checkout(createPostgresStorage(pool, { scope }), scope, 'second', 2)
    if (outcome === 'commit') await assert.rejects(attempt, { code: 'slot_taken' })
    else await attempt
  } finally {
    await pool.end()
  }
}
