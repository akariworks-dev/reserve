import assert from 'node:assert/strict'
import { Client } from 'pg'

const connectionString = process.env.RESERVE_TEST_PG
assert(connectionString, 'Set RESERVE_TEST_PG to a disposable local reserve_contract database')
const target = new URL(connectionString)
assert(['postgres:', 'postgresql:'].includes(target.protocol))
assert.equal(target.hostname, '127.0.0.1')
assert.equal(target.pathname, '/reserve_contract')
assert.equal(target.search, '')

const payload = process.argv[2] === '--payload'
const adapter = payload ? 'payload' : 'native'
const db = new Client({ connectionString })
const day = 86_400_000
const step = 7_200_000
const high = '(scope,resource,high,low)'
const rangeType = payload ? 'numrange' : 'int8range'
const range = `${rangeType}(low,high,'[)')`
const variants = {
  existing: null,
  high,
  low: '(scope,resource,low,high)',
  covering: high + (payload ? ' INCLUDE (units,expires,created_at)' : ' INCLUDE (claim,units,expires)'),
  partial: high + ' WHERE expires IS NULL',
  gist: 'USING gist (' + range + ')',
  scopedGist: 'USING gist (scope,resource,' + range + ')',
}
type Variant = keyof typeof variants

function seed(start: number, count: number) {
  const extra = payload ? ',id,created_at,updated_at' : ''
  const dates = payload ? ",i,now()+i*interval '1 second',now()" : ''
  return db.query(`INSERT INTO interval_sample(scope,claim,resource,low,high,units,expires${extra})
    SELECT 'site', i::text, 'staff'||(i%100), t, t+900000, 1,
      CASE WHEN (i/100)%10=0 THEN t+60000 END${dates}
    FROM generate_series($1::int,$2::int) i
    CROSS JOIN LATERAL (SELECT (i/100)*${step}::bigint AS t) s`, [start, start + count - 1])
}

function median(times: number[]) {
  return +times.sort((a, b) => a - b)[Math.floor(times.length / 2)].toFixed(3)
}

type Plan = { 'Index Name'?: string; Plans?: Plan[]; 'Actual Rows': number; 'Local Hit Blocks': number; 'Local Read Blocks': number }
function indexes(p: Plan): string[] {
  return p['Index Name'] ? [p['Index Name']] : (p.Plans ?? []).flatMap(indexes)
}

async function probe(n: number, variant: Variant, fraction: number, days: number, expected?: string[]) {
  const from = Math.floor(n / 100 * fraction) * step
  const overlap = variant === 'gist' || variant === 'scopedGist'
    ? `${range} && ${rangeType}($3,$4,'[)')` : 'high>$3 AND low<$4'
  const sql = `SELECT resource,low,high,units,expires FROM interval_sample
    WHERE scope=$1 AND resource=ANY($2) AND ${overlap}
    AND (expires IS NULL OR expires>$5)
    ${payload ? 'ORDER BY created_at DESC' : 'AND claim IS DISTINCT FROM $6'}`
  const args = ['site', ['staff0', 'staff1', 'pool'], from, from + days * day, from, ...(payload ? [] : [null])]
  const rows = (await db.query(sql, args)).rows.map(r => JSON.stringify(r)).sort()
  const availableSteps = n / 100 - from / step
  assert.equal(rows.length, 2 * Math.min(days * day / step, availableSteps))
  if (expected) assert.deepEqual(rows, expected)
  const times = []
  for (let i = 0; i < 7; i++) {
    const result = await db.query<{ 'QUERY PLAN': { Plan: Plan; 'Execution Time': number }[] }>(
      'EXPLAIN (ANALYZE, BUFFERS, TIMING OFF, FORMAT JSON) ' + sql, args)
    const [{ Plan: plan, 'Execution Time': ms }] = result.rows[0]['QUERY PLAN']
    assert.equal(plan['Actual Rows'], rows.length)
    times.push(ms)
    if (i === 6) console.log(JSON.stringify({ adapter, n, variant, fraction, days, rows: rows.length, ms: median(times),
      indexes: indexes(plan), blocks: plan['Local Hit Blocks'] + plan['Local Read Blocks'] }))
  }
  return rows
}

async function measure(n: number) {
  if (payload) {
    await db.query('CREATE TEMP TABLE interval_sample (LIKE public.reserve_allocations INCLUDING INDEXES)')
    await db.query('ALTER TABLE pg_temp.interval_sample RENAME COLUMN claim_ref TO claim')
    await db.query('ALTER TABLE pg_temp.interval_sample RENAME COLUMN resource_ref TO resource')
  } else {
    await db.query(`CREATE TEMP TABLE interval_sample (scope text,claim text,resource text,low bigint,
      high bigint,units bigint,expires bigint)`)
  }
  await seed(0, n)
  if (!payload) await db.query('CREATE INDEX by_claim ON interval_sample(scope,claim)')
  await db.query('VACUUM ANALYZE interval_sample')
  const windows = [[.01, 1], [.5, 1], [.5, 30], [.99, 1]]
  const reference: string[][] = []
  for (const variant of Object.keys(variants) as Variant[]) {
    if (!payload && variant === 'existing') continue
    await db.query('BEGIN')
    try {
      if (variant === 'scopedGist') await db.query('CREATE EXTENSION IF NOT EXISTS btree_gist')
      const start = performance.now()
      if (variants[variant]) await db.query('CREATE INDEX candidate ON interval_sample ' + variants[variant])
      if (variant === 'partial') {
        await db.query('CREATE INDEX expiring ON interval_sample ' + high + ' WHERE expires IS NOT NULL')
      }
      const buildMs = Math.round(performance.now() - start)
      // Rolled-back inserts can still grow existing indexes. Count just the candidates.
      const size = await db.query(`SELECT coalesce(sum(pg_relation_size(indexrelid)), 0) AS bytes
        FROM pg_index WHERE indrelid='pg_temp.interval_sample'::regclass
        AND indexrelid IN (to_regclass('pg_temp.candidate'), to_regclass('pg_temp.expiring'))`)
      const bytes = Number(size.rows[0].bytes)
      console.log(JSON.stringify({ adapter, n, variant, buildMs, bytes }))
      for (const [i, [fraction, days]] of windows.entries()) {
        reference[i] = await probe(n, variant, fraction, days, reference[i])
      }
      const inserts = []
      for (let i = 0; i < 5; i++) {
        const before = performance.now()
        await seed(n + i * 1000, 1000)
        inserts.push(performance.now() - before)
      }
      console.log(JSON.stringify({ adapter, n, variant, insert1000ms: median(inserts) }))
    } finally {
      await db.query('ROLLBACK')
    }
  }
  await db.query('DROP TABLE pg_temp.interval_sample')
}

await db.connect()
try {
  const sizes = process.argv.slice(payload ? 3 : 2).map(Number)
  for (const n of sizes.length ? sizes : [10_000, 100_000, 1_000_000]) {
    assert([10_000, 100_000, 1_000_000, 10_000_000].includes(n))
    await measure(n)
  }
} finally {
  await db.end()
}
