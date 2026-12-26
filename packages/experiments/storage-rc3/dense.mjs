import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { createReserve } from '@akariworks/reserve'
import { createPostgresStorage, installPostgres } from '@akariworks/reserve-postgres'
import { reader } from '../../postgres/reader.js'
import { catalog, query } from '../../contract/fixtures.ts'
import { parallel } from '../../contract/planning-fixture.ts'
import { pgPool } from './db.mjs'
import { bounded } from './bounded.mjs'

const scope = randomUUID()
const clock = () => Date.parse('2029-01-01T00:00Z')
const pg = pgPool(),
  prepared = pgPool(true)
const day = 86400000,
  base = Date.parse(query.range.from)
const seed = catalog(16)
seed.resources.at(-1).quantity = 2
async function fixture() {
  await installPostgres(pg)
  const storage = createPostgresStorage(pg, { scope })
  await createReserve({ storage: () => storage, clock })
    .forAdmin({ scope, grants: { manageCatalog: true } })
    .catalog.apply(seed)
  // Same shape as availability-postgres.ts, plus 48-hour exceptions.
  await pg.query(
    `WITH claims AS (
    INSERT INTO reserve_core.claims(scope,ref,revision,body)
    SELECT $1::text, g::text, 1, jsonb_build_object('actor','fixture','status','confirmed')
    FROM generate_series(0,399999) g RETURNING scope, ref
  ), slots AS (
    SELECT scope,ref,'staff'||(ref::int%16) AS staff, ref::int/16 AS t,
      $2::bigint+(ref::int/16-12500)*7200000::bigint AS start_ms FROM claims
  )
  INSERT INTO reserve_core.allocations(scope,claim,resource,low,high,units)
  SELECT scope,ref,staff,start_ms,start_ms+CASE WHEN t%997=0 THEN 172800000 ELSE 900000 END,1 FROM slots`,
    [scope, base],
  )
  await pg.query(
    'CREATE INDEX IF NOT EXISTS rc3_long ON reserve_core.allocations(scope,resource,high,low) WHERE high-low>86400000',
  )
  await pg.query('ANALYZE reserve_core.allocations')
}
function api(pool, split) {
  const storage = createPostgresStorage(pool, { scope })
  if (split)
    storage.busy = reader((sql, ...args) => pool.query(bounded(sql), [scope, ...args])).busy
  return createReserve({ storage: () => storage, clock }).forRequest({
    scope,
    principal: 'reader',
    timezone: 'UTC',
  }).availability
}
try {
  await fixture()
  const adapters = {
    pg: api(pg, false),
    prepared: api(prepared, false),
    bounded: api(pg, true),
    both: api(prepared, true),
  }
  const date = (d) => new Date(base + d * day).toISOString().slice(0, 10)
  for (const [offset, job] of [
    [-1000, 'day'],
    [0, 'day'],
    [1000, 'day'],
    [0, 'plan'],
  ]) {
    const range = { from: date(offset), to: date(offset + 1) }
    const read = (a) =>
      job === 'day'
        ? a.search({ ...query, range, projection: 'summary' })
        : a.findPlans({ ...parallel, range, limit: 10 })
    const expected = await read(adapters.pg)
    assert.equal(job === 'day' ? expected[0].slotCount : expected.length, job === 'day' ? 13 : 10)
    const order = Object.keys(adapters)
    const times = Object.fromEntries(order.map((name) => [name, []]))
    for (let i = -12; i < 100; i++) {
      for (const name of order) {
        const samples = await Promise.all(
          Array.from({ length: 4 }, async () => {
            const begin = performance.now()
            const value = await read(adapters[name])
            if (i >= 0) times[name].push(performance.now() - begin)
            return value
          }),
        )
        for (const value of samples) assert.deepEqual(value, expected)
      }
      order.push(order.shift())
    }
    for (const [name, t] of Object.entries(times)) {
      t.sort((a, b) => a - b)
      console.log(
        JSON.stringify({
          name,
          job,
          offset,
          n: t.length,
          p50: +t[199].toFixed(3),
          p95: +t[379].toFixed(3),
        }),
      )
    }
  }
} finally {
  await Promise.all([pg.end(), prepared.end()])
}
