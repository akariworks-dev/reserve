import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
const groups = new Map()
const input = readFileSync(process.argv[2], 'utf8')
  .trim()
  .split('\n')
  .filter((l) => l.startsWith('{"round":'))
assert.equal(input.length, 72)
for (const line of input) {
  const r = JSON.parse(line)
  assert.equal(r.n, 64)
  assert.equal(r.accepted, r.job === 'race' ? 8 : 64)
  const key = r.job + ',' + r.mode
  if (!groups.has(key)) groups.set(key, [])
  groups.get(key).push(r)
}
console.log(
  'job,mode,rps_min,rps_median,rps_max,p50_ms,p95_ms,sql_per_attempt,versions_per_attempt,version_reads_per_attempt',
)
for (const [key, r] of [...groups.entries()].sort()) {
  assert.deepEqual(
    r.map((e) => e.round),
    [1, 2, 3],
  )
  const ordered = (k) => r.map((e) => e[k]).sort((a, b) => a - b)
  const perOp = ['sql', 'versions', 'retention'].map((k) => {
    const values = ordered(k)
    assert.equal(values[0], values[2])
    return values[0] / 64
  })
  console.log([key, ...ordered('rps'), ordered('p50')[1], ordered('p95')[1], ...perOp].join(','))
}
