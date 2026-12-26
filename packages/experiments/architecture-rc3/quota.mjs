import assert from 'node:assert/strict'
import { Client, Pool } from 'pg'
import { createAdmin } from '@akariworks/reserve/admin'
import { installPostgres, createPostgresStorage } from '@akariworks/reserve-postgres'
import { installSeries, createSeries } from '@akariworks/reserve-recurrence'
import { catalog, clock, stage, visits } from '../../contract/fixtures.ts'
const connectionString = process.env.RESERVE_TEST_PG
assert.equal(connectionString, 'postgres://postgres:local@127.0.0.1:25432/reserve_contract')
const timing = process.argv.includes('--time')
let stats
class Meter extends Client {
  query(sql, ...args) {
    const res = super.query(sql, ...args)
    if (!stats) return res
    stats.calls++
    if (typeof sql === 'string' && sql.includes("c.body->>'actor' = $2")) {
      stats.reads++
      return res.then((result) => {
        stats.rows += result.rows.length
        if (!timing) stats.bytes += Buffer.byteLength(JSON.stringify(result.rows))
        return result
      })
    }
    return res
  }
}
const pool = new Pool({ connectionString, max: 2, Client: Meter })
const command = (count, key) => ({
  key,
  plan: visits([stage]),
  rule: { first: '2032-01-05', time: '09:00', timeZone: 'UTC', frequency: 'daily', count },
})
async function setup(mode, limit) {
  process.env.RC3_QUOTA_MODE = mode
  const scope = crypto.randomUUID()
  const store = createPostgresStorage(pool, { scope })
  await createAdmin(store).catalog.apply(catalog())
  const ctx = {
    scope,
    pool,
    actor: 'owner',
    clock,
    outbox: ['a', 'b'],
    constraints: { maxActivePerOwner: limit },
  }
  return { store, ctx }
}
async function verify(scope, n) {
  for (const [name, count] of Object.entries({
    commands: n,
    claims: n,
    events: n,
    allocations: 2 * n,
    deliveries: 2 * n,
  })) {
    const {
      rows: [{ total }],
    } = await pool.query(
      'select count(*)::int total from reserve_core.' + name + ' where scope=$1',
      [scope],
    )
    assert.equal(total, count, name)
  }
}
async function run(mode, n, round, prior = 0) {
  const { ctx } = await setup(mode, n + prior)
  if (prior) {
    const before = command(prior, 'prior')
    before.rule.time = '13:00'
    await createSeries(ctx, before)
  }
  const input = command(n, 'cmd')
  stats = { calls: 0, reads: 0, rows: 0, ...(timing ? { prior } : { bytes: 0 }) }
  const start = performance.now()
  const result = await createSeries(ctx, input)
  const ms = +(performance.now() - start).toFixed(2)
  const measured = stats
  stats = undefined
  assert.equal(result.occurrences.length, n)
  assert.equal(measured.reads, mode === 'local' ? 1 : n)
  assert.equal(measured.rows, mode === 'local' ? prior : prior * n + (n * (n - 1)) / 2)
  assert.deepEqual(await createSeries(ctx, input), result)
  await verify(ctx.scope, n + prior)
  if (round) console.log(JSON.stringify({ mode, n, round, ms, ...measured }))
}
try {
  await installPostgres(pool)
  await installSeries(pool)
  const modes = ['rc3', 'project', 'local']
  for (const mode of modes) {
    await run(mode, 5, 0)
    const { ctx } = await setup(mode, 4)
    await assert.rejects(createSeries(ctx, command(5, 'retry')), {
      code: 'owner_limit',
      occurrence: 4,
    })
    await verify(ctx.scope, 0)
    await createSeries(ctx, command(4, 'retry'))
    await verify(ctx.scope, 4)
  }
  for (const [n, prior] of timing
    ? [
        [100, 0],
        [100, 50],
      ]
    : [
        [10, 0],
        [50, 0],
        [100, 0],
      ]) {
    for (let round = 1; round <= (timing ? 12 : 6); round++) {
      for (const mode of modes) await run(mode, n, round, prior)
      modes.push(modes.shift())
      if (round % 3 === 0) modes.reverse()
    }
  }
} finally {
  await pool.end()
}
