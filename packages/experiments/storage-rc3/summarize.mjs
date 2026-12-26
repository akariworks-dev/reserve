import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
const groups = new Map()
for (const file of process.argv.slice(2)) {
  const lines = readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .filter((l) => l.startsWith('{"round":'))
  assert.equal(lines.length, file.includes('native') ? 114 : file.includes('locks') ? 45 : 21, file)
  for (const line of lines) {
    const row = JSON.parse(line)
    const key = [row.clients, row.job, row.name].join(',')
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(row)
  }
}
console.log(
  'clients,workload,adapter,rps_min,rps_median,rps_max,p50_ms,p95_ms,p99_ms,win95_ms,reject95_ms',
)
for (const [key, rows] of [...groups.entries()].sort()) {
  assert.deepEqual(
    rows.map((r) => r.round),
    [1, 2, 3],
  )
  const median = (k) => rows.map((r) => r[k]).sort((a, b) => a - b)[1]
  console.log(
    [
      key,
      ...rows.map((r) => r.rps).sort((a, b) => a - b),
      ...['p50', 'p95', 'p99', 'win95', 'reject95'].map(median),
    ].join(','),
  )
}
