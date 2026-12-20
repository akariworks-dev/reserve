import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import { Pool } from 'pg'
import { createReserve, type Storage } from '@akariworks/reserve'
import { createPostgresStorage, withPostgresTransaction } from '@akariworks/reserve-postgres'
import { catalog, clock, stage } from './fixtures.js'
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
  let child: Promise<void> | undefined
  let failure: unknown
  try {
    await withPostgresTransaction(pool, async ({ client, storage }) => {
      await checkout(storage(scope), scope, 'first', 0)
      const { rows: [host] } = await client.query('SELECT pg_backend_pid() AS pid')
      child = run(process.execPath, [import.meta.filename, scope, rollback ? 'rollback' : 'commit'],
        { timeout: 20000 }).then(() => {}, error => { failure = error })
      // A separate session sees new workers. Other suites may also wait for this
      // transaction during provisioning, so match both ends of the wait.
      for (let i = 0; i < 500; i++) {
        if (failure) throw failure
        const { rowCount } = await pool.query(
          'SELECT 1 FROM pg_stat_activity WHERE application_name=$1 AND $2=ANY(pg_blocking_pids(pid))',
          [scope, host.pid],
        )
        if (rowCount) {
          if (rollback) throw abort
          return
        }
        await sleep(10)
      }
      assert.fail('second process did not wait for the shared pool')
    })
  } catch (error) {
    if (error !== abort) throw error
  } finally {
    await child
  }
  if (failure) throw failure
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
