import assert from 'node:assert/strict'
import { expected, plan, key, workers, poolSizes } from './plan.mjs'
export const sum = (xs) => xs.reduce((a, b) => a + b, 0)
export function stats(xs) {
  if (!xs.length) return null
  assert(xs.every((x) => Number.isFinite(x) && x >= -0.01))
  const sorted = xs.toSorted((a, b) => a - b)
  const p = (q) => sorted[Math.ceil(sorted.length * q) - 1]
  return {
    n: xs.length,
    avg: sum(xs) / xs.length,
    p50: p(0.5),
    p95: p(0.95),
    p99: p(0.99),
    max: sorted.at(-1),
  }
}

function validateWave(wave) {
  const { test, rows, counts, elapsed, seq, mode } = wave
  const desk = ['hot', 'spread', 'desk'].includes(test) ? 4 : 0
  const match = test === 'race' ? 8 : desk && test !== 'desk' ? 16 : 0
  const claims = expected[test]
  const seen = new Set()
  assert.equal(rows.length, desk + (test === 'desk' ? 0 : 16))
  assert.equal(rows.filter((r) => r.kind === 'desk' && r.outcome === 'ok').length, desk)
  assert.equal(rows.filter((r) => r.kind === 'match').length, match)
  assert.equal(rows.filter((r) => r.outcome === 'ok').length, test === 'retry' ? 16 : claims)
  assert.equal(rows.filter((r) => r.outcome === 'ok' && r.kind === 'match').length, counts.offers)
  assert.equal(counts.entries, match)
  assert.equal(counts.claims, claims)
  assert.equal(counts.allocations, 2 * claims)
  for (const r of rows) {
    assert.equal(r.id, seq + '-' + r.i)
    assert(Number.isInteger(r.i) && r.i >= (test === 'desk' ? 16 : 0) && r.i < 16 + desk)
    assert(!seen.has(r.i))
    seen.add(r.i)
    assert.equal(r.kind, r.i < match ? 'match' : r.i < 16 ? 'book' : 'desk')
    assert(Number.isInteger(r.pid) && r.pid > 0)
    assert.equal(typeof r.saturated, 'boolean')
    assert(Number.isInteger(r.worker) && r.worker >= 0 && r.worker < workers)
    if (r.kind === 'match' && mode === 'scope') assert.equal(r.worker, 0)
    else assert.equal(r.worker, r.i % workers)
    assert(['ok', 'empty', 'conflict', 'lost'].includes(r.outcome))
    if (r.outcome === 'lost') assert(test === 'race')
    if (r.kind === 'match') assert(r.outcome !== 'conflict')
    else assert(r.outcome === 'ok' || r.outcome === 'conflict')
    assert.equal(r.sql, sum(Object.values(r.calls)))
    assert.equal(r.calls.begin, 1)
    const aborted = r.outcome === 'conflict' || r.outcome === 'lost'
    assert.equal(r.calls[aborted ? 'rollback' : 'commit'], 1)
    assert.equal((r.calls.commit ?? 0) + (r.calls.rollback ?? 0), 1)
    assert(r.total <= r.elapsed + 0.01 && r.elapsed <= elapsed + 0.01)
    assert(Math.abs(r.queue + r.active - r.total) < 0.01)
    assert(Math.abs(r.pool + r.covered + r.outside - r.active) < 0.01)
    assert(Math.abs(r.pool - r.untilRelease - r.dispatch) < 0.01)
    assert(r.lease + r.pool <= r.active + 0.01)
    assert(sum(r.waits.map((v) => v.ms)) <= r.lease + 1)
    for (const wait of r.waits) assert(wait.ms > 0 && wait.ms <= r.ms[wait.stage] + 1)
  }
}

function group(waves, kind) {
  const data = waves.flatMap((w) => w.rows.filter((row) => row.kind === kind))
  if (!data.length) return []
  const sample = (f) => stats(data.map(f))
  const server = (r, stage) =>
    sum(r.waits.filter((v) => !stage || v.stage === stage).map((v) => v.ms))
  const sql = stats(waves.map((w) => sum(w.rows.filter((r) => r.kind === kind).map((r) => r.sql))))
  const { test, mode, profile, size } = waves[0]
  return [
    {
      test,
      mode,
      profile,
      size,
      kind,
      n: data.length,
      ok: data.filter((r) => r.outcome === 'ok').length,
      conflicts: data.filter((r) => r.outcome === 'conflict').length,
      lost: data.filter((r) => r.outcome === 'lost').length,
      empty: data.filter((r) => r.outcome === 'empty').length,
      saturated: data.filter((r) => r.saturated).length,
      reclaimed: data.filter((r) => r.untilRelease > 0).length,
      disagreed: data.filter((r) => r.saturated !== r.untilRelease > 0).length,
      logged: data.filter((r) => r.waits.length).length,
      sql,
      ...Object.fromEntries(
        [
          'total',
          'pool',
          'untilRelease',
          'dispatch',
          'queue',
          'active',
          'lease',
          'covered',
          'outside',
        ].map((k) => [k, sample((r) => r[k])]),
      ),
      commit: stats(data.flatMap((r) => (r.ms.commit === undefined ? [] : [r.ms.commit]))),
      rollback: stats(data.flatMap((r) => (r.ms.rollback === undefined ? [] : [r.ms.rollback]))),
      driver: Object.fromEntries(
        ['resource', 'journal', 'key', 'service'].map((k) => [k, sample((r) => r.ms[k] ?? 0)]),
      ),
      server: {
        total: sample((r) => server(r)),
        ...Object.fromEntries(
          ['resource', 'journal', 'key', 'service'].map((k) => [k, sample((r) => server(r, k))]),
        ),
      },
      batch: stats(waves.map((w) => w.elapsed)),
      first:
        kind === 'match'
          ? stats(
              waves
                .filter((w) => w.counts.offers)
                .map((w) =>
                  Math.min(
                    ...w.rows
                      .filter((r) => r.kind === 'match' && r.outcome === 'ok')
                      .map((r) => r.elapsed),
                  ),
                ),
            )
          : null,
    },
  ]
}

export function summarize(records) {
  const meta = records[0],
    end = records.at(-1)
  assert(meta.type === 'meta' && end.type === 'end' && end.active === 0 && end.deadlocks === 0)
  assert(/^[a-f0-9]{40}(?:\+local)?$/.test(meta.commit))
  assert(meta.calibration >= 35 && meta.db.threshold === '10ms' && meta.workers === workers)
  assert(meta.rounds >= 1 && meta.rounds <= 128 && Number.isInteger(meta.rounds))
  for (const k of ['fsync', 'sync', 'full_page', 'locklog']) assert.equal(meta.db[k], 'on')
  const sessions = meta.size === 'compare' ? sum(poolSizes) : meta.size
  assert.equal(meta.sessions, sessions * workers)
  // Controls deliberately hold one transaction open. Never mix them into latencies.
  assert.deepEqual(
    end.controls,
    ['employee', 'room-buffer'].flatMap((conflict) =>
      ['main', 'rc5'].flatMap((profile) =>
        ['match', 'book'].map((winner) => ({
          conflict,
          profile,
          winner,
          claims: 1,
          allocations: 2,
        })),
      ),
    ),
  )
  const all = records.slice(1, -1)
  const first = meta.rounds === 1 ? 0 : -1
  const reference = plan(meta.size, 0)
  assert.equal(end.seq, all.length)
  assert.equal(all.length, (meta.rounds - first) * reference.length)
  let logged = 0,
    index = 0
  for (let round = first; round < meta.rounds; round++) {
    for (const variant of plan(meta.size, round)) {
      const wave = all[index++]
      assert(wave.type === 'wave' && wave.seq === index && wave.round === round)
      assert.equal(key(wave), key(variant), 'Missing or out-of-order batch')
      validateWave(wave)
      logged += sum(wave.rows.map((r) => r.waits.length))
    }
  }
  assert.equal(logged, end.loggedWaits)
  const measured = all.filter((w) => w.round >= 0)
  const groups = []
  const batches = Map.groupBy(measured, key)
  for (const variant of reference) {
    const waves = batches.get(key(variant))
    assert.equal(waves.length, meta.rounds)
    for (const kind of ['book', 'desk', 'match']) groups.push(...group(waves, kind))
  }
  const tally = (list) => ({
    waves: list.length,
    commands: sum(list.map((w) => w.rows.length)),
    allocations: sum(list.map((w) => w.counts.allocations)),
    claims: sum(list.map((w) => w.counts.claims)),
    offers: sum(list.map((w) => w.counts.offers)),
    sql: sum(list.flatMap((w) => w.rows.map((r) => r.sql))),
    waits: sum(list.flatMap((w) => w.rows.map((r) => r.waits.length))),
  })
  return { meta, end, measured: tally(measured), includingWarmup: tally(all), groups }
}
