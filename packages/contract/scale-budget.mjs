import assert from 'node:assert/strict'

export function verifyScale(report, { baseline, limitsJSON, toleranceFraction } = {}) {
  // Check database round trips even on shared runners with noisy timings.
  const { profile } = report
  const budgets = { search: 3, plan: 3, book: report.combineReads ? 7 : 8 }
  for (const [name, max] of Object.entries(budgets)) {
    const { sqlPerOp, p95 } = report.results[name]
    assert(sqlPerOp > 0 && sqlPerOp <= max, name + ' SQL budget exceeded')
    assert(Number.isFinite(p95) && p95 > 0, name + ' invalid p95')
  }
  if (limitsJSON) {
    const limits = JSON.parse(limitsJSON)[profile]
    for (const [name, result] of Object.entries(report.results)) {
      assert(Number.isFinite(limits?.[name]) && limits[name] > 0, 'Missing p95 limit: ' + profile + '.' + name)
      assert(result.p95 <= limits[name], name + ' exceeded p95 limit')
    }
  }
  if (baseline) {
    const previous = baseline
    assert.equal(!!previous.combineReads, !!report.combineReads, 'Incompatible baseline: combineReads')
    for (const key of ['profile', 'staff', 'claims', 'clients', 'days', 'steps', 'connections', 'samples', 'warmup'])
      assert.equal(previous[key], report[key], 'Incompatible baseline: ' + key)
    const tolerance = Number(toleranceFraction ?? 0.25)
    assert(Number.isFinite(tolerance) && tolerance >= 0)
    for (const [name, result] of Object.entries(report.results))
      assert(result.p95 <= previous.results[name].p95 * (1 + tolerance), name + ' p95 regression')
  }
}
