import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
const [info, ...rows] = readFileSync(process.argv[2], 'utf8')
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line))
assert(info.node && info.pg && info.mysql)
const modes = ['pg', 'prepared', 'mysql']
const n = rows.length / modes.length
assert([3, 12].includes(n))
const byMode = (mode) => rows.filter((r) => r.mode === mode)
const base = byMode('pg')
console.log(
  'mode,rounds,cycles,deliveries,cycles_s_min,cycles_s_median,cycles_s_max,p50_ms,p95_ms,deliveries_s_median,rounds_faster_than_pg,rounds_lower_p95_than_pg',
)
for (const mode of modes) {
  const data = byMode(mode)
  assert.equal(data.length, n)
  data.forEach((r, i) => {
    assert.deepEqual([r.round, r.clients, r.count, r.deliveries], [i + 1, 8, 40, 400])
  })
  const median = (key) => {
    const values = data.map((r) => r[key]).sort((a, b) => a - b)
    return +((values[Math.floor((n - 1) / 2)] + values[Math.floor(n / 2)]) / 2).toFixed(3)
  }
  const rates = data.map((r) => r.lifecyclesPerSecond)
  console.log(
    [
      mode,
      n,
      40 * n,
      400 * n,
      Math.min(...rates),
      median('lifecyclesPerSecond'),
      Math.max(...rates),
      median('p50'),
      median('p95'),
      median('deliveriesPerSecond'),
      mode === 'pg' ? '' : rates.filter((v, i) => v > base[i].lifecyclesPerSecond).length,
      mode === 'pg' ? '' : data.filter((r, i) => r.p95 < base[i].p95).length,
    ].join(','),
  )
}
