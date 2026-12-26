import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// Compare only passes from one run. A mean of batch rates overweights fast
// batches, and a mean of p95s is not a percentile of the combined workload.
export function summarizeWrites(text) {
  const [header, ...batches] = text.trim().split(/\r?\n/).map(line => JSON.parse(line))
  const { samples, repeats, experiment } = header
  if (experiment === 'resource-time-32' || experiment === 'instances') {
    const instances = experiment === 'instances'
    assert.equal(header.blocks, instances ? 2 : 4)
    for (const batch of batches) {
      assert(Number.isInteger(batch.block) && batch.block >= 1 && batch.block <= header.blocks)
      assert(Number.isInteger(batch.pass) && batch.pass >= 1 && batch.pass <= repeats)
      batch.pass = (batch.pass - 1) * header.blocks + batch.block
    }
    return sameDaySummary(repeats * header.blocks, batches, instances ? 16 : 8)
  }
  if (experiment === 'resource-time') return sameDaySummary(repeats, batches, 24)
  if (experiment === 'same-day') return sameDaySummary(repeats, batches)
  assert(Number.isInteger(samples) && samples > 0 && Number.isInteger(repeats) && repeats > 0,
    'Missing profile header')
  const variants = new Map()
  for (const batch of batches) {
    const { clients, limit, pattern, locking, combineReads, combineWrites, prepared, commitDelayUs } = batch
    const config = { clients, limit, pattern, locking, combineReads, combineWrites, prepared, commitDelayUs }
    const key = JSON.stringify(config)
    if (!variants.has(key)) variants.set(key, { config, passes: new Map() })
    const { passes } = variants.get(key)
    assert(Number.isInteger(batch.pass) && batch.pass >= 1 && batch.pass <= repeats && !passes.has(batch.pass),
      'Duplicate or invalid pass')
    assert(batch.n === samples && Number.isFinite(batch.ops) && batch.ops > 0, 'Invalid batch')
    if (pattern === 'mixed') {
      assert(batch.groups?.shared?.n + batch.groups?.independent?.n === samples, 'Missing mixed traffic samples')
    }
    passes.set(batch.pass, batch)
  }
  assert(variants.size && (experiment !== 'mixed' || variants.size === 8), 'Incomplete experiment')
  return [...variants.values()].map(({ config, passes }) => {
    assert(passes.size === repeats, 'Missing pass')
    const rows = [...passes.values()].sort((a, b) => a.pass - b.pass)
    const seconds = rows.reduce((sum, row) => sum + row.n / row.ops, 0)
    function distribution(series) {
      const n = series.reduce((sum, row) => sum + row.n, 0)
      function mean(key) {
        const value = series.reduce((sum, row) => sum + row.n * row.mean[key], 0) / n
        assert(Number.isFinite(value) && value >= 0, 'Invalid timing for ' + key)
        return value
      }
      const p95ByPass = series.map(row => row.p95)
      assert(p95ByPass.every(ms => Number.isFinite(ms) && ms >= 0), 'Invalid p95')
      return { n, total: mean('total'), checkout: mean('checkout'), held: mean('held'), p95ByPass }
    }
    return { ...config, ops: samples * repeats / seconds, ...distribution(rows),
      ...(config.pattern === 'mixed' && {
        shared: distribution(rows.map(row => row.groups.shared)),
        independent: distribution(rows.map(row => row.groups.independent)),
      }) }
  })
}

if (import.meta.main) {
  const summary = summarizeWrites(readFileSync(process.argv[2] ?? 0, 'utf8'))
  console.log(JSON.stringify(summary, (_, v) => typeof v === 'number' ? Math.round(v * 1000) / 1000 : v, 2))
}

// Same-day waves retain every latency, so percentiles can use the full sample.
function sameDaySummary(repeats, batches, expected = 16) {
  assert(Number.isSafeInteger(repeats) && repeats > 0)
  const groups = new Map()
  for (const batch of batches) {
    const { limit, locking, combineReads, clients, slots, minutes, pass, attempts } = batch
    const config = { limit, locking, combineReads, clients, slots, minutes, buffered: batch.buffered, instances: batch.instances }
    const key = JSON.stringify(config)
    if (!groups.has(key)) groups.set(key, { config, passes: new Map() })
    const { passes } = groups.get(key)
    assert(Number.isInteger(pass) && pass > 0 && pass <= repeats && !passes.has(pass), 'Invalid pass')
    assert.equal(attempts.length, clients)
    assert.equal(attempts.filter(a => a.id).length, slots)
    passes.set(pass, batch)
  }
  assert.equal(groups.size, expected, 'Incomplete same-day comparison')
  return [...groups.values()].map(({ config, passes }) => {
    assert.equal(passes.size, repeats, 'Missing pass')
    const waves = [...passes.values()].sort((a, b) => a.pass - b.pass)
    const all = waves.flatMap(w => w.attempts)
    const mean = key => {
      const ms = all.reduce((sum, a) => sum + a[key], 0) / all.length
      assert(Number.isFinite(ms) && ms >= 0)
      return ms
    }
    function latency(rows) {
      if (!rows.length) return null
      const times = rows.map(r => r.total).sort((a, b) => a - b)
      const at = p => times[Math.ceil(times.length * p) - 1]
      return { n: times.length, p50: at(.5), p95: at(.95), p99: at(.99), max: times.at(-1) }
    }
    return { ...config, ...latency(all), total: mean('total'), checkout: mean('checkout'),
      held: mean('held'), lock: mean('lock'), accepted: latency(all.filter(a => a.id)),
      taken: latency(all.filter(a => !a.id)), elapsedByPass: waves.map(w => w.elapsed) }
  })
}
