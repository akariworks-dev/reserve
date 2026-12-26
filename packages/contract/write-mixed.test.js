import { summarizeWrites } from './write-summary.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mixedSlot, mixedSummary } from './write-mixed.mjs'
import { summarize } from './waitlist-diagnostics.ts'

test('mixed traffic fixes the hot share independently of worker speed and avoids double booking', () => {
  const slots = new Set()
  let shared = 0
  for (let i = 0; i < 5100; i++) {
    // Includes warm-up and the longest supported measured batch.
    const { staff, day, hour } = mixedSlot(i, (i * 13) % 100)
    assert.equal(staff === 0, i % 5 === 0)
    if (staff === 0) shared++
    assert(staff >= 0 && staff <= 100 && day >= 0 && day <= i)
    assert(Number.isInteger(hour) && hour >= 0 && hour < 8)
    const key = [staff, day, hour].join('/')
    assert(!slots.has(key))
    slots.add(key)
  }
  assert.equal(shared, 1020)
  assert.deepEqual(mixedSlot(35, 18), { staff: 0, day: 0, hour: 7 })
  assert.deepEqual(mixedSlot(40, 4), { staff: 0, day: 1, hour: 0 })
})

test('latency distributions stay separate for shared and independent staff under either lock mode', () => {
  for (const phase of ['dayGate', 'catalogLock']) {
    const rows = [100, 8, 20, 2].map((total, i) => ({
      shared: i % 2 === 0, total, checkout: total / 2, held: total / 2, [phase]: total / 4,
    }))
    const before = structuredClone(rows)
    const { shared, independent } = mixedSummary(rows, summarize)
    assert.deepEqual(rows, before)
    assert.deepEqual(shared, { n: 2, p50: 20, p95: 100, p99: 100,
      mean: { total: 60, checkout: 30, held: 30, lockStatement: 15 } })
    assert.equal(independent.n, 2)
    assert.equal(independent.p95, 8)
    assert.equal(independent.mean.lockStatement, 1.25)
  }
})

test('repeated write summaries weight by elapsed time, keep tails separate and reject missing passes', () => {
  const header = { samples: 100, repeats: 2, experiment: 'reads' }
  const first = { pass: 1, n: 100, ops: 100, p95: 25, mean: { total: 15, checkout: 5, held: 10 } }
  const second = { ...first, pass: 2, ops: 400, p95: 10, mean: { total: 5, checkout: 1, held: 4 } }
  const read = (...rows) => summarizeWrites([header, ...rows].map(row => JSON.stringify(row)).join('\n'))
  const [summary] = read(second, first)
  assert.equal(summary.ops, 160)
  assert.equal(summary.checkout, 3)
  assert.deepEqual(summary.p95ByPass, [25, 10])
  assert.throws(() => read(first), /Missing pass/)
  assert.throws(() => read(first, first), /Duplicate/)
})

test('mixed summaries require all eight variants and preserve independent tails', () => {
  const header = { samples: 100, repeats: 1, experiment: 'mixed' }
  const mean = { total: 14, checkout: 5, held: 9 }
  const groups = { shared: { n: 20, mean, p95: 70 }, independent: { n: 80, mean, p95: 18 } }
  const rows = [32, 64].flatMap(limit => ['resource', 'resource-day'].flatMap(locking =>
    [true, false].map(combineReads => ({
      limit, locking, combineReads, pattern: 'mixed', clients: 100,
      pass: 1, n: 100, ops: 200, p95: 50, mean, groups,
    }))))
  const read = () => summarizeWrites([header, ...rows].map(row => JSON.stringify(row)).join('\n'))
  assert.deepEqual(read()[0].independent.p95ByPass, [18])
  assert.equal(read()[0].shared.n, 20)
  rows.pop()
  assert.throws(read, /Incomplete experiment/)
  rows[0].groups = {}
  assert.throws(read, /Missing mixed traffic samples/)
})
