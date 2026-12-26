import assert from 'node:assert/strict'
import { setup, prefix, example } from './cms-fixture.mjs'
import { stage, visits } from '../../contract/fixtures.ts'
const p = await setup()
const pool = p.db.pool
let counters
const seen = new WeakSet()
pool.on('acquire', (client) => {
  if (seen.has(client)) return
  seen.add(client)
  const query = client.query
  client.query = function (arg, ...args) {
    if (counters) {
      const sql = typeof arg === 'string' ? arg : arg.text
      counters.sql++
      if (sql.includes('unnest(ARRAY')) counters.batches++
      if (sql.includes('select distinct on') && sql.includes('deliveries')) counters.heads++
      if (sql.includes('insert into "_')) counters.versions++
      if (sql.includes('select "_')) counters.retention++
    }
    return query.call(this, arg, ...args)
  }
})
async function verify(mode, scope, job, total) {
  const rich = ['rich', 'fanout'].includes(job)
  const expected = {
    claims: total,
    allocations: total * (rich ? 2 : 1),
    commands: total,
    events: total,
    deliveries: total * (rich ? (job === 'rich' ? 2 : 6) : 0),
  }
  for (const [kind, count] of Object.entries(expected)) {
    const table = prefix(mode) + '_' + kind
    const {
      rows: [row],
    } = await pool.query(`SELECT count(*)::int AS n FROM ${table} WHERE scope=$1`, [scope])
    assert.equal(row.n, count, table)
    if (mode !== 'noVersions') {
      const {
        rows: [versions],
      } = await pool.query(
        `SELECT count(*)::int AS n, count(DISTINCT parent_id)::int AS parents
        FROM _${table}_v WHERE version_scope=$1`,
        [scope],
      )
      assert.deepEqual(versions, { n: count, parents: count }, table)
    }
  }
}
const quick = process.argv.includes('--quick')
const warm = quick ? 0 : 16,
  n = quick ? 8 : 64
async function measure(mode, job, round) {
  const { scope, workers } = await example(p, mode, job)
  const race = job === 'race',
    replay = job === 'replay',
    rich = ['rich', 'fanout'].includes(job)
  const input = { key: '0', plan: visits([{ ...stage, service: 'other' }]) }
  const prior = replay ? await workers[0].bookings.create(input) : undefined
  let begin,
    accepted = 0
  const times = []
  for (let offset = 0; offset < n + warm; offset += 8) {
    if (offset === warm) {
      counters = { sql: 0, batches: 0, heads: 0, versions: 0, retention: 0 }
      begin = performance.now()
    }
    const results = await Promise.all(
      workers.map(async (worker, i) => {
        const resource = job === 'spread' || race ? 'staff0' : 'staff' + i
        const startTime = new Date(
          Date.UTC(2034, 0, 1 + offset + (job === 'spread' ? i : 0), 10),
        ).toISOString()
        const args = {
          key: String(offset),
          plan: visits([{ resource, startTime, service: rich ? 'visit' : 'other' }]),
        }
        const start = performance.now()
        let ok = true
        try {
          const r = replay
            ? await workers[0].bookings.create(input)
            : await worker.bookings.create(args)
          if (replay) assert.deepEqual(r, prior)
          else assert.equal(r.status, 'pending')
        } catch (e) {
          if (!race || e.code !== 'slot_taken') throw e
          ok = false
        }
        if (offset >= warm) times.push(performance.now() - start)
        return ok
      }),
    )
    const successes = results.filter(Boolean).length
    assert.equal(successes, race ? 1 : 8)
    if (offset >= warm) accepted += successes
  }
  const elapsed = performance.now() - begin
  const counts = counters
  counters = undefined
  if (!replay) {
    const day = ['days', 'all', 'both'].includes(mode),
      batch = rich && ['batch', 'all', 'both'].includes(mode)
    assert.equal(
      counts.batches,
      (day ? n : 0) + (batch ? n : 0),
      JSON.stringify({ job, mode, counts }),
    )
    assert.equal(counts.heads, batch ? n : 0)
  }
  await verify(mode, scope, job, replay ? 1 : (n + warm) / (race ? 8 : 1))
  times.sort((a, b) => a - b)
  const q = (f) => +times[Math.ceil(f * n) - 1].toFixed(2)
  console.log(
    JSON.stringify({
      round,
      mode,
      job,
      n,
      accepted,
      rps: +((n * 1000) / elapsed).toFixed(1),
      p50: q(0.5),
      p95: q(0.95),
      ...counts,
    }),
  )
}
const cases = {
  independent: ['rc3', 'retain', 'noVersions', 'both', 'all'],
  spread: ['rc3', 'days', 'both', 'all'],
  race: ['rc3', 'days', 'both', 'all'],
  rich: ['rc3', 'batch', 'both', 'retain', 'all', 'noVersions'],
  fanout: ['rc3', 'batch', 'all'],
  replay: ['rc3', 'batch'],
}
try {
  for (let round = 1; round <= (quick ? 1 : 3); round++) {
    for (const [job, modes] of Object.entries(cases)) {
      for (const mode of modes) await measure(mode, job, round)
      modes.push(modes.shift())
    }
  }
} finally {
  await p.destroy()
}
