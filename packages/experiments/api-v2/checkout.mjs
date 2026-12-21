// Run inside the packed consumer against the exact example from README.md.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { Pool } from 'pg'
import { createReserve } from '@akariworks/reserve'
import { createPostgresStorage } from '@akariworks/reserve-postgres'
import { catalog, clock, stage } from '../../contract/fixtures.js'
import { installTestPostgres } from '../../contract/postgres-setup.ts'
import { checkout } from './example.ts'

const url = process.env.RESERVE_TEST_PG
test('documented checkout commits once and returns the original receipt on retry', { skip: !url }, async t => {
  const pool = new Pool({ connectionString: url })
  t.after(() => pool.end())
  await installTestPostgres(pool)
  const scope = randomUUID()
  const reserve = createReserve({ storage: scope => createPostgresStorage(pool, { scope }), clock })
  await reserve.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog())
  const book = checkout(pool, clock)
  const run = () => book(scope, 'customer', 'purchase', stage.startTime)
  const receipt = await run()
  assert.equal(receipt.expiresAt, clock() + 120000)
  assert.deepEqual(await run(), receipt)
  const api = reserve.forRequest({ scope, principal: 'customer' })
  assert.equal((await api.bookings.get({ id: receipt.id })).status, 'pending')
})
