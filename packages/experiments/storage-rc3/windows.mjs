// SQL-only microbenchmark. Include the client, projection and result transfer.
// No changes to application tables. Use an isolated connection per temp table.
import assert from 'node:assert/strict'
import { pgPool, myPool } from './db.mjs'
const n = 400000,
  step = 7200000,
  day = 86400000
const log = (record) => console.log(JSON.stringify(record))
const quantile = (times, p) =>
  +times.sort((a, b) => a - b)[Math.ceil(times.length * p) - 1].toFixed(3)
const probes = [
  [0.01, 1],
  [0.5, 1],
  [0.5, 30],
  [0.99, 1],
].map(([f, days]) => {
  const from = Math.floor((n / 16) * f) * step
  return { f, days, from, to: from + days * day, expected: [] }
})
// Include 48h occupancy, durations of exactly one day and expiry at the left endpoint.
function make(i) {
  const t = Math.floor(i / 16),
    low = t * step
  const high = low + (t % 997 === 0 ? 2 * day : t % 501 === 0 ? day : 900000)
  return ['site', String(i), 'staff' + (i % 16), low, high, 1, t % 10 === 0 ? low : null]
}
function values(r) {
  return [r.resource, +r.low, +r.high, +r.units, r.expires === null ? null : +r.expires].join(',')
}
for (let i = 0; i < n; i += 16)
  for (const offset of [0, 1]) {
    const [, claim, resource, low, high, units, expires] = make(i + offset)
    for (const p of probes)
      if (
        low < p.to &&
        high > p.from &&
        (expires === null || expires > p.from) &&
        claim !== '100'
      ) {
        p.expected.push(values({ resource, low, high, units, expires }))
      }
  }
for (const p of probes) p.expected.sort()

for (const dialect of ['pg', 'mysql']) {
  const pg = dialect === 'pg'
  const pool = pg ? pgPool() : myPool()
  const db = pg ? await pool.connect() : await pool.getConnection()
  const query = async (sql, args = []) =>
    pg ? (await db.query(sql, args)).rows : (await db.query(sql, args))[0]
  try {
    await query(`CREATE TEMPORARY TABLE slots(scope VARCHAR(128),claim VARCHAR(128),resource VARCHAR(128),
      low BIGINT NOT NULL,high BIGINT NOT NULL,units BIGINT,expires BIGINT
      ${pg ? '' : ', extended TINYINT GENERATED ALWAYS AS (high-low>86400000) VIRTUAL'})${pg ? '' : ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin'}`)
    async function seed(base, size) {
      const rows = Array.from({ length: size }, (_, i) => make(base + i))
      if (pg)
        await query(
          'INSERT INTO slots SELECT * FROM unnest($1::text[],$2::text[],$3::text[],$4::bigint[],$5::bigint[],$6::bigint[],$7::bigint[])',
          rows[0].map((_, i) => rows.map((r) => r[i])),
        )
      else
        await query('INSERT INTO slots (scope,claim,resource,low,high,units,expires) VALUES ?', [
          rows,
        ])
    }
    for (let i = 0; i < n; i += 5000) await seed(i, 5000)
    await query('CREATE INDEX by_claim ON slots(scope,claim)')
    await query('CREATE INDEX busy ON slots(scope,resource,high,low)')
    for (const variant of ['base', 'bounded']) {
      if (variant === 'bounded') {
        if (pg)
          await query(
            'CREATE INDEX exceptions ON slots(scope,resource,high,low) WHERE high-low>86400000',
          )
        else
          await query(
            'ALTER TABLE slots DROP INDEX busy, ADD INDEX by_length(scope,resource,extended,high,low)',
          )
      }
      await query(pg ? 'VACUUM ANALYZE slots' : 'ANALYZE TABLE slots')
      for (const { f, days, from, to, expected } of probes) {
        const cols = 'SELECT resource,low,high,units,expires FROM slots WHERE '
        const ids = ['staff0', 'staff1', 'pool']
        const filter = pg
          ? 'scope=$1 AND resource=ANY($2) AND high>$3 AND low<$4 AND (expires IS NULL OR expires>$5) AND claim IS DISTINCT FROM $6'
          : 'scope=? AND resource IN (?,?,?) AND high>? AND low<? AND (expires IS NULL OR expires>?) AND claim<>?'
        const args = pg
          ? ['site', ids, from, to, from, '100']
          : ['site', ...ids, from, to, from, '100']
        let sql = cols + filter
        if (variant === 'bounded') {
          if (pg)
            sql += ` AND high<$4::bigint+86400000 UNION ALL ${cols}${filter} AND high>=$4::bigint+86400000 AND high-low>86400000`
          else {
            sql += ' AND ((extended=0 AND high<?) OR extended=1)'
            args.push(to + day)
          }
        }
        const read = async () => (pg ? query(sql, args) : (await db.execute(sql, args))[0])
        const times = []
        for (let i = -5; i < 40; i++) {
          const start = performance.now()
          const rows = await read()
          if (i >= 0) times.push(performance.now() - start)
          assert.deepEqual(rows.map(values).sort(), expected)
        }
        const explain = await query('EXPLAIN ' + sql, args)
        const plan = pg
          ? explain.map((r) => r['QUERY PLAN'].trim()).filter((l) => l.includes('Scan'))
          : explain.map(({ type, key, rows, Extra }) => ({ type, key, rows, Extra }))
        log({
          dialect,
          variant,
          n,
          f,
          days,
          rows: expected.length,
          p50: quantile(times, 0.5),
          p95: quantile(times, 0.95),
          plan,
        })
      }
    }
  } finally {
    db.release()
    await pool.end()
  }
}
