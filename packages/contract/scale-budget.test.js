import test from 'node:test'
import assert from 'node:assert/strict'
import { verifyScale } from './scale-budget.mjs'

const report = { profile: 'small', combineReads: true, clients: 1, results: {
  search: { sqlPerOp: 3, p95: 10 }, plan: { sqlPerOp: 3, p95: 20 }, book: { sqlPerOp: 7, p95: 30 },
} }

test('scale checks enforce round trips even without timing thresholds', () => {
  verifyScale(report)
  const extra = structuredClone(report)
  extra.results.book.sqlPerOp++
  assert.throws(() => verifyScale(extra), /book SQL budget/)
  verifyScale({ ...extra, combineReads: false })
  assert.throws(() => verifyScale(report, { baseline: { ...report, combineReads: false } }), /Incompatible baseline/)
  extra.results.book.sqlPerOp--
  extra.results.plan.sqlPerOp++
  assert.throws(() => verifyScale(extra), /plan SQL budget/)
})

test('absolute limits and relative p95 comparisons reject regressions and mismatched workloads', () => {
  const limitsJSON = JSON.stringify({ small: { search: 10, plan: 20, book: 29 } })
  assert.throws(() => verifyScale(report, { limitsJSON }), /book exceeded/)
  const baseline = structuredClone(report)
  baseline.results.search.p95 = 8
  verifyScale(report, { baseline })
  assert.throws(() => verifyScale(report, { baseline, toleranceFraction: 0.24 }), /search p95/)
  baseline.clients++
  assert.throws(() => verifyScale(report, { baseline }), /Incompatible baseline/)
})
