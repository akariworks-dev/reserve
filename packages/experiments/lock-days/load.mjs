import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { catalog, clock, visits } from '../../contract/fixtures.ts'

const mode = process.argv[2]
assert.ok(['row', 'standalone'].includes(mode))
const connectionString = process.env.RESERVE_TEST_PG
const url = new URL(connectionString)
assert.equal(url.hostname, '127.0.0.1')
assert.equal(url.pathname, '/reserve_contract')
assert.equal(url.search, '')
const { createReserve } = await import('@akariworks/reserve')
const { createPostgresStorage, installPostgres } = await import('@akariworks/reserve-postgres')

const pool = new Pool({ connectionString, max: 8, statement_timeout: 8000 })
let statements = 0
pool.on('connect', (client) => {
  const query = client.query
  client.query = function (...args) {
    statements++
    return query.apply(this, args)
  }
})
try {
  await installPostgres(pool)
  const reserve = createReserve({
    storage: (scope) => createPostgresStorage(pool, { scope, locking: mode === 'standalone' ? 'resource-day' : 'resource' }),
    clock,
  })
  const start = Temporal.Instant.from('2032-01-05T09:00:00Z')
  for (const topology of ['warmup', 'spread', 'packed']) {
    const scope = randomUUID()
    await reserve.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog())
    const { bookings } = reserve.forRequest({ scope, principal: 'customer' })
    const count = topology === 'warmup' ? 32 : 128
    const inputs = Array.from({ length: count }, (_, i) => {
      // The same 16 days x eight one-hour slots. Change submission order only.
      const offset =
        topology === 'packed'
          ? 24 * Math.floor(i / 8) + (i % 8)
          : 24 * (i % 16) + Math.floor(i / 16)
      const startTime = start.add({ hours: offset }).toString({ fractionalSecondDigits: 3 })
      return { key: String(i), plan: visits([{ resource: 'staff0', service: 'other', startTime }]) }
    })
    statements = 0
    const before = performance.now()
    for (let i = 0; i < count; i += 8) {
      await Promise.all(inputs.slice(i, i + 8).map((input) => bookings.create(input)))
    }
    const elapsed = performance.now() - before
    const calls = statements
    for (const table of ['claims', 'allocations', 'events', 'commands']) {
      const result = await pool.query(
        'SELECT count(*)::int AS n FROM reserve_core.' + table + ' WHERE scope=$1',
        [scope],
      )
      assert.equal(result.rows[0].n, count, table)
    }
    const overlap = await pool.query(
      `SELECT 1 FROM reserve_core.allocations a JOIN reserve_core.allocations b
      ON a.scope=b.scope AND a.resource=b.resource AND a.claim<>b.claim AND a.low<b.high AND b.low<a.high
      WHERE a.scope=$1 LIMIT 1`,
      [scope],
    )
    assert.equal(overlap.rowCount, 0)
    if (topology !== 'warmup')
      console.log(JSON.stringify({ mode, topology, count, elapsed, calls }))
  }
} finally {
  await pool.end()
}
