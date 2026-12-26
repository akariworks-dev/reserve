import { Pool } from 'pg'
import assert from 'node:assert/strict'
import { createReserve } from '@akariworks/reserve'
import { createReserveMetrics } from '@akariworks/reserve/worker'
import { createPostgresStorage, installPostgres } from '@akariworks/reserve-postgres'
import { createSeries, installSeries } from '@akariworks/reserve-recurrence'
import { previewAvailability } from '@akariworks/reserve-recurrence/preview'
import { catalog, clock, stage, visits } from '../../contract/fixtures.ts'
const connectionString = process.env.RESERVE_TEST_PG
assert.equal(connectionString, 'postgres://postgres:local@127.0.0.1:25432/reserve_contract')
const pool = new Pool({ connectionString, max: 5 })
const input = (key, count = 3, time = '09:00') => ({
  key,
  plan: visits([stage]),
  rule: { first: '2032-01-05', time, timeZone: 'UTC', frequency: 'daily', count },
})
async function setup(limit) {
  const scope = crypto.randomUUID()
  const storage = createPostgresStorage(pool, { scope })
  const constraints = { maxActivePerOwner: limit }
  const host = createReserve({
    storage: () => storage,
    clock,
    constraints,
    settings: { holdMs: 1000 },
  })
  await host.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog())
  const api = host.forRequest({ scope, principal: 'owner' })
  const count = async () =>
    +(await pool.query('select count(*) n from reserve_core.claims where scope=$1', [scope]))
      .rows[0].n
  return { ctx: { scope, pool, clock, actor: 'owner', constraints }, api, count, storage }
}
function report(example, data) {
  console.log(JSON.stringify({ mode: process.env.RC3_QUOTA_MODE, example, ...data }))
}
try {
  await installPostgres(pool)
  await installSeries(pool)
  for (const mode of ['rc3', 'project', 'local']) {
    process.env.RC3_QUOTA_MODE = mode
    {
      const { ctx, count } = await setup(5)
      const results = await Promise.allSettled([
        createSeries(ctx, input('a')),
        createSeries(ctx, input('b', 3, '11:00')),
      ])
      assert.equal(results.filter((e) => e.status === 'fulfilled').length, 1)
      const { reason } = results.find((e) => e.status === 'rejected')
      assert.equal(reason.code, 'owner_limit')
      assert.equal(reason.occurrence, 2)
      assert.equal(await count(), 3)
      report('two_series', { committed: 3, rejection: reason.code, index: reason.occurrence })
    }
    {
      const { ctx, api, count } = await setup(3)
      const hold = await api.holds.create({
        key: 'hold',
        plan: visits([{ ...stage, startTime: '2032-01-05T13:00Z' }]),
      })
      let now = clock()
      const timed = {
        ...ctx,
        clock: () => now,
        observe(e) {
          if (e.outcome === 'success') now = hold.expiresAt
        },
      }
      await assert.rejects(createSeries(ctx, input('k')), { code: 'owner_limit', occurrence: 2 })
      assert.equal(await count(), 1)
      const saved = await createSeries(timed, input('k'))
      assert.equal(saved.occurrences.length, 3)
      assert.deepEqual(await createSeries(timed, input('k')), saved)
      assert.equal(await count(), 4)
      report('existing_hold_expires_inside_batch', {
        initialRejection: true,
        committedAfterExpiry: 3,
        replay: true,
      })
    }
    {
      const { ctx, count } = await setup(2)
      const labels = [],
        observed = []
      const meter = createReserveMetrics({
        createCounter(name) {
          return {
            add(_, attrs) {
              if (name === 'reserve.operations') labels.push(attrs)
            },
          }
        },
        createHistogram() {
          return { record() {} }
        },
      })
      await assert.rejects(
        createSeries(
          {
            ...ctx,
            observe(e) {
              observed.push({ joined: e.joined, outcome: e.outcome })
              meter(e)
            },
          },
          input('x'),
        ),
        { code: 'owner_limit', occurrence: 2 },
      )
      assert.equal(await count(), 0)
      assert.deepEqual(
        observed.map((e) => e.outcome),
        ['success', 'success', 'conflict'],
      )
      assert(observed.every((e) => e.joined))
      assert(labels.every((e) => !('joined' in e)))
      report('metrics_after_rollback', { claims: 0, observed, labels })
    }
    {
      const { ctx, storage, count } = await setup(4)
      const settings = { pendingMs: 1000 }
      const { key, ...data } = input('clock')
      let now = clock(),
        reads = 0
      const preview = await previewAvailability(
        {
          actor: ctx.actor,
          constraints: ctx.constraints,
          settings,
          clock: () => now,
          storage: {
            ...storage,
            async busy(...args) {
              if (++reads === 2) now += 1001
              return storage.busy(...args)
            },
          },
        },
        data,
      )
      assert(preview.available)
      now = clock()
      let saved = 0
      await assert.rejects(
        createSeries(
          {
            ...ctx,
            settings,
            clock: () => now,
            observe(e) {
              if (e.outcome === 'success' && ++saved === 1) now += 1001
            },
          },
          { key, ...data },
        ),
        { code: 'past', occurrence: 0 },
      )
      assert.equal(await count(), 0)
      report('pending_timeout_between_visits', {
        preview: preview.available,
        create: 'past',
        index: 0,
        claims: 0,
      })
    }
  }
} finally {
  await pool.end()
}
