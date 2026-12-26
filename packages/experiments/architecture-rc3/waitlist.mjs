import { Pool } from 'pg'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createWaitlist, installWaitlist } from '@akariworks/reserve-waitlist'
import { createAdmin } from '@akariworks/reserve/admin'
import { createPostgresStorage } from '@akariworks/reserve-postgres'
import { installTestPostgres } from '../../contract/postgres-setup.ts'
import { catalog, clock, stage, visits } from '../../contract/fixtures.ts'

const connectionString = process.env.RESERVE_TEST_PG
const url = new URL(connectionString)
assert.equal(url.hostname, '127.0.0.1')
assert.equal(url.pathname, '/reserve_contract')
assert.equal(url.search, '')
const pool = new Pool({ connectionString, max: 1 })
const log = record => console.log(JSON.stringify(record))
let queries = []
pool.on('connect', client => {
  const run = client.query.bind(client)
  client.query = (sql, ...args) => {
    queries.push(typeof sql === 'string' ? sql : sql.text)
    return run(sql, ...args)
  }
})

async function poll(size) {
  const scope = randomUUID()
  const queue = createWaitlist({ pool, scope, reserve: { clock } })
  await createAdmin(createPostgresStorage(pool, { scope })).catalog.apply(catalog())
  for (let i = 0; i < size; i++) {
    const startTime = new Date(Date.parse(stage.startTime) + i * 86400000).toISOString()
    const plan = visits([{ ...stage, startTime }])
    for (const owner of ['a','b']) await queue.forOwner(owner).join({ plan, key: String(i) })
  }
  for (const pass of ['free', 'busy']) {
    queries = []
    const { offers, errors } = await queue.poll({ limit: size })
    assert.deepEqual(errors, [])
    assert.equal(offers.length, pass === 'free' ? size : 0)
    log({ pass, size, statements: queries.length, replay: queries.filter(q => q.includes('FROM reserve_waitlist.commands')).length,
      records: queries.filter(q => q.includes('INTO reserve_waitlist.commands')).length })
  }
  queries = []
  const later = createWaitlist({ pool, scope, reserve: { clock: () => Date.parse('2033-01-01T00:00Z') } })
  assert.equal((await later.expire({ key: 'expire', limit: size })).length, size)
  log({ pass: 'expiry', size, statements: queries.length,
    writes: queries.filter(q => q.includes('INTO reserve_waitlist.outbox')).length })
}

const filter = "FROM reserve_waitlist.entries WHERE scope=$1 AND state->>'status'='waiting' AND due_at>$3"
const plans = {
  documents: `SELECT DISTINCT ON (queue) queue, state ${filter} AND queue>$2
    ORDER BY queue, priority DESC, joined_at, entry_id LIMIT $4`,
  keys: `SELECT DISTINCT queue ${filter} AND queue>$2 ORDER BY queue LIMIT $4`,
  seek: `WITH RECURSIVE page(queue, n) AS (
    SELECT $2::text, 0
    UNION ALL
    SELECT head.queue, page.n+1 FROM page CROSS JOIN LATERAL
      (SELECT queue ${filter} AND queue>page.queue ORDER BY queue LIMIT 1) head WHERE page.n<$4
    ) SELECT queue FROM page WHERE n>0 ORDER BY n`,
}
async function pages(depth) {
  const scope = randomUUID()
  // Synthetic rows for query plans only. Roll back the complete data set.
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query(`INSERT INTO reserve_waitlist.entries(scope,entry_id,owner_id,queue,priority,joined_at,state,due_at)
      SELECT $1, gen_random_uuid()::text, 'customer', lpad(((i-1)/$2)::text,64,'0'), 0, i,
        jsonb_build_object('status','waiting','plan',repeat('x',240)), $3
      FROM generate_series(1,25000) i`, [scope, depth, clock()+86400000])
    await client.query('ANALYZE reserve_waitlist.entries')
    const args = [scope, '', clock(), 25]
    const results = {}
    for (const [name, sql] of Object.entries(plans)) {
      const { rows } = await client.query(sql, args)
      assert.deepEqual(rows.map(row => row.queue), Array.from({ length: 25 }, (_,i) => String(i).padStart(64,'0')))
      results[name] = []
    }
    for (let i = 0; i < 9; i++) {
      for (const [name, sql] of Object.entries(plans)) {
        const { rows } = await client.query('EXPLAIN (ANALYZE, BUFFERS, TIMING OFF, FORMAT JSON) ' + sql, args)
        const plan = rows[0]['QUERY PLAN'][0]
        results[name].push({ ms: plan['Execution Time'], hits: plan.Plan['Shared Hit Blocks'] })
      }
    }
    for (const [name, samples] of Object.entries(results)) log({ depth, name, ...samples.sort((a,b) => a.ms-b.ms)[4] })
  } finally {
    await client.query('ROLLBACK')
    client.release()
  }
}

try {
  await installTestPostgres(pool)
  await installWaitlist(pool)
  for (const depth of [1, 10, 1000]) await pages(depth)
  for (const size of [1, 25, 100]) await poll(size)
} finally {
  await pool.end()
}
