import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { createReserve } from '@akariworks/reserve'
import { catalog, clock, query, stage, visits } from '../../contract/fixtures.ts'
import { parallel } from '../../contract/planning-fixture.ts'
import { connect } from './db.mjs'

const mode = process.argv[2] ?? 'native'
const locks = mode === 'locks'
const native = mode === 'native' || locks
const log = (record) => console.log(JSON.stringify(record))
async function setup() {
  if (native) return connect()
  if (['wal', 'delete'].includes(mode)) return (await import('./sqlite-disk.mjs')).disk(mode)
  assert(['sqlite', 'payload'].includes(mode))
  if (mode === 'sqlite') delete process.env.RESERVE_TEST_PG
  else
    assert.equal(
      process.env.RESERVE_TEST_PG,
      'postgres://postgres:local@127.0.0.1:25432/reserve_contract',
    )
  const { start, pg } = await import('../../contract/payload.ts')
  const { createPayloadStorage } = await import('@akariworks/reserve-payload')
  const { configureSeries } = await import('../../contract/payload-series.js')
  const { configureWaitlist } = await import('../../contract/payload-waitlist.js')
  const payload = await start([
    ...configureSeries('indexed').collections,
    ...configureWaitlist('indexed').collections,
  ])
  const anchor = pg ? undefined : await payload.db.client.transaction('deferred')
  return {
    info: { mode, node: process.version },
    stores: {
      [mode]: (scope) =>
        createPayloadStorage(payload, { scope, serialize: !pg, layout: 'indexed' }),
    },
    async close() {
      await anchor?.rollback()
      await payload.destroy()
    },
  }
}

const db = await setup()
log(db.info)
const warm = 24
async function measure(name, storage, job, n, clients, round) {
  const scope = randomUUID()
  const rich = job === 'rich',
    race = job === 'race',
    replay = job === 'replay',
    read = ['day', 'plan'].includes(job)
  const reserve = createReserve({
    storage,
    clock,
    ...(rich ? { outbox: ['mail', 'crm'], constraints: { maxActivePerOwner: 1000 } } : {}),
  })
  const seed = catalog(8)
  seed.resources.at(-1).quantity = 8
  await reserve.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(seed)
  const workers = Array.from({ length: clients }, (_, i) =>
    reserve.forRequest({ scope, principal: 'p' + i, timezone: 'UTC' }),
  )
  const summary = { ...query, projection: 'summary' }
  const expected = read ? await workers[0].availability.search(summary) : null
  if (read) assert.equal(expected[0].slotCount, 29)
  const input = { key: 'original', plan: visits([stage]) }
  const original = replay ? await workers[0].bookings.create(input) : null
  const times = [],
    wins = [],
    rejects = []
  let begin
  for (let offset = 0; offset < n + warm; offset += clients) {
    if (offset === warm) begin = performance.now()
    const results = await Promise.all(
      workers.map(async (worker, i) => {
        const date = offset + (job === 'spread' ? i : 0)
        const resource = job === 'spread' || job === 'packed' || race ? 'staff0' : 'staff' + i
        const startTime = new Date(
          Date.UTC(2034, 0, 1 + date, job === 'packed' ? 9 + i : 10),
        ).toISOString()
        const request = {
          key: 'k' + offset,
          plan: visits([{ resource, startTime, service: rich ? 'visit' : 'other' }]),
        }
        const start = performance.now()
        let result,
          ok = true
        try {
          if (job === 'day') result = await worker.availability.search(summary)
          else if (job === 'plan')
            result = await worker.availability.findPlans({
              ...parallel,
              range: query.range,
              limit: 10,
            })
          else if (replay) result = await workers[0].bookings.create(input)
          else result = await worker.bookings.create(request)
        } catch (error) {
          if (!race || error.code !== 'slot_taken') throw error
          ok = false
        }
        const elapsed = performance.now() - start
        if (offset >= warm) {
          times.push(elapsed)
          ;(ok ? wins : rejects).push(elapsed)
        }
        if (job === 'day') assert.deepEqual(result, expected)
        else if (job === 'plan') {
          assert.equal(result.length, 10)
          assert.equal(result[0].startTime, stage.startTime)
        } else if (replay) assert.deepEqual(result, original)
        else if (ok) assert.equal(result.status, 'pending')
        return ok
      }),
    )
    assert.equal(results.filter(Boolean).length, race ? 1 : clients)
  }
  const elapsed = performance.now() - begin
  function q(a, p) {
    return a.length ? +a.sort((x, y) => x - y)[Math.ceil(p * a.length) - 1].toFixed(3) : null
  }
  const stats = {
    round,
    name,
    job,
    clients,
    n,
    ok: wins.length,
    p50: q(times, 0.5),
    p95: q(times, 0.95),
    p99: q(times, 0.99),
    win95: q(wins, 0.95),
    reject95: q(rejects, 0.95),
    rps: +((n * 1000) / elapsed).toFixed(1),
  }
  if (native && !read) {
    const expected = replay ? 1 : (n + warm) / (race ? clients : 1)
    const tables = ['claims', 'allocations', 'commands', 'events', 'deliveries']
    if (name.startsWith('mysql')) tables.push('mutex')
    const counts = []
    for (const table of tables) {
      counts.push(
        name.startsWith('mysql')
          ? (
              await db.my.execute('SELECT count(*) n FROM rc3_' + table + ' WHERE scope=?', [scope])
            )[0][0].n
          : Number(
              (
                await db.pg.query(
                  'SELECT count(*) n FROM reserve_core.' + table + ' WHERE scope=$1',
                  [scope],
                )
              ).rows[0].n,
            ),
      )
    }
    assert.deepEqual(counts.slice(0, 5), [
      expected,
      expected * (rich || replay ? 2 : 1),
      expected,
      expected,
      rich ? 2 * expected : 0,
    ])
    stats.counts = counts
  }
  log(stats)
}
try {
  const entries = Object.entries(db.stores).filter(([name]) =>
    locks ? name !== 'prepared' : name !== 'mysqlDays',
  )
  for (const clients of native && !locks ? [1, 8] : [8]) {
    const jobs = locks
      ? ['spread', 'packed', 'race']
      : clients === 1
        ? ['day', 'independent', 'rich']
        : ['day', 'plan', 'independent', 'spread', 'race', 'rich', 'replay']
    for (let round = 1; round <= 3; round++) {
      for (const job of jobs) {
        for (const [name, store] of entries) {
          if (
            (clients === 1 || ['day', 'plan', 'replay'].includes(job)) &&
            ['days', 'combined'].includes(name)
          )
            continue
          await measure(name, store, job, locks ? 256 : native ? 160 : 80, clients, round)
        }
        entries.push(entries.shift())
      }
    }
  }
  if (native) {
    const plans = (
      await db.prepared.query(
        "SELECT count(*) AS plans, sum(generic_plans) AS generic, sum(custom_plans) AS custom FROM pg_prepared_statements WHERE name LIKE 'reserve_%'",
      )
    ).rows[0]
    assert(+plans.plans > 0)
    log(plans)
  }
} finally {
  await db.close()
}
