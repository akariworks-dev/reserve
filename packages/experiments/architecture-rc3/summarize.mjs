import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
const rows = readFileSync(process.argv[2] ?? 'quota.jsonl', 'utf8')
  .trim()
  .split('\n')
  .map((l) => JSON.parse(l))
const timed = 'prior' in rows[0]
assert.equal(rows.length, timed ? 72 : 54)
console.log('visits,prior,mode,calls,reads,rows,bytes,min_ms,median_ms,max_ms')
for (const [n, prior] of timed
  ? [
      [100, 0],
      [100, 50],
    ]
  : [
      [10, 0],
      [50, 0],
      [100, 0],
    ]) {
  for (const mode of ['rc3', 'project', 'local']) {
    const group = rows.filter((r) => r.mode === mode && r.n === n && (r.prior ?? 0) === prior)
    const ms = group.map((r) => r.ms).sort((a, b) => a - b)
    assert.deepEqual(
      group.map((r) => r.round),
      Array.from({ length: timed ? 12 : 6 }, (_, i) => i + 1),
    )
    const fixed = ['calls', 'reads', 'rows', 'bytes'].map((k) => {
      const values = new Set(group.map((r) => r[k]))
      assert.equal(values.size, 1)
      return group[0][k]
    })
    const mid = ms.length / 2
    console.log(
      [n, prior, mode, ...fixed, ms[0], +((ms[mid - 1] + ms[mid]) / 2).toFixed(3), ms.at(-1)].join(
        ',',
      ),
    )
  }
}
