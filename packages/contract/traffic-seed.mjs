import assert from 'node:assert/strict'
import { Pool } from 'pg'
import { createReserve } from '@akariworks/reserve'
import { createPostgresStorage, installPostgres } from '@akariworks/reserve-postgres'
import { catalog, clock, stage } from './fixtures.ts'
import { localDatabase } from './pg-benchmark.mjs'

const millions = Number(process.argv[2])
assert([1, 10].includes(millions), 'Choose 1 or 10 million claims')
const pool = new Pool({ connectionString: localDatabase() })
const scope = 'load'
try {
  await installPostgres(pool)
  const { rows } = await pool.query('SELECT 1 FROM reserve_core.catalog WHERE scope=$1 LIMIT 1', [scope])
  assert.equal(rows.length, 0, 'Use a fresh disposable database')
  const reserve = createReserve({ clock, storage: scope => createPostgresStorage(pool, { scope }) })
  await reserve.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog(1000))
  // Keep the synthetic rows out of the measured calendar. Bound transaction
  // size so foreign-key trigger state does not grow with the full history.
  for (let start = 0; start < millions * 1000000; start += 50000) {
    await pool.query(`WITH inserted AS (
      INSERT INTO reserve_core.claims (scope, ref, revision, body)
      SELECT $1::text, g::text, 1, '{"actor":"fixture","status":"confirmed"}'::jsonb
      FROM generate_series($2::int+1, $2::int+50000) g RETURNING scope, ref
    ), slots AS (
      SELECT scope, ref, 'staff'||((ref::int-1)%1000) AS resource,
        $3::bigint - ((ref::int-1)/1000+1)*86400000::bigint AS low FROM inserted
    ) INSERT INTO reserve_core.allocations (scope, claim, resource, low, high, units)
      SELECT scope, ref, resource, low, low+3600000, 1 FROM slots`,
    [scope, start, Date.parse(stage.startTime)])
  }
  await pool.query('ANALYZE reserve_core.allocations')
  await pool.query('CHECKPOINT')
} finally {
  await pool.end()
}
