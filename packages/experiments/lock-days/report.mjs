import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
for (const path of process.argv.slice(2)) {
  const rows = readFileSync(path, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
  assert.equal(rows.length, 16)
  for (const [key, values] of Object.entries(
    Object.groupBy(rows, (r) => r.mode + ' ' + r.topology),
  )) {
    assert.equal(values.length, 4)
    const calls = new Set(values.map((r) => r.calls / r.count))
    assert.equal(calls.size, 1)
    const ms = values.map((r) => r.elapsed).sort((a, b) => a - b)
    console.log(
      path,
      key,
      [...calls][0],
      ((ms[1] + ms[2]) / 2).toFixed(1),
      ms.map((v) => v.toFixed(1)),
    )
  }
}
