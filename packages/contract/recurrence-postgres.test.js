import { waitForLock } from './postgres-lock.ts'
import { installTestPostgres } from './postgres-setup.ts'
import { createReserveMetrics, createTransactionMetrics } from '@akariworks/reserve/worker'
import { createAdmin } from '@akariworks/reserve/admin'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { Pool } from 'pg'
import { createReserve } from '@akariworks/reserve'
import { createPostgresStorage, withPostgresTransaction } from '@akariworks/reserve-postgres'
import { catalog, clock, stage, visits } from './fixtures.ts'
import { createSeriesClient, ReserveApiError } from '@akariworks/reserve-sdk/series'
import { previewAvailability } from '@akariworks/reserve-recurrence/preview'
import { seriesOperations } from '@akariworks/reserve-contracts/series'
import {
  cancelSeries, changeOccurrence, createSeries, getSeries, installSeries, previewCancellation,
  previewSeriesMove, rescheduleSeries, createSeriesHandler,
} from '@akariworks/reserve-recurrence'

const url = process.env.RESERVE_TEST_PG
const rule = { first: '2032-01-05', time: '09:00', timeZone: 'UTC', frequency: 'daily', count: 3 }
const input = { key: 'buy', rule, plan: visits([stage]) }

test('transactional series on independent PostgreSQL sessions', { skip: !url && 'set RESERVE_TEST_PG' }, async t => {
  const target = new URL(url)
  assert.equal(target.hostname, '127.0.0.1')
  assert.equal(target.pathname, '/reserve_contract')
  assert.equal(target.search, '')
  const pool = new Pool({ connectionString: url, max: 8 })
  t.after(() => pool.end())
  await installTestPostgres(pool)
  await installSeries(pool)
  function bookingsFor(ctx, principal = ctx.actor) {
    return createReserve({ storage: () => ctx.storage, clock, outbox: ctx.outbox })
      .forRequest({ scope: ctx.scope, principal }).bookings
  }

  async function setup() {
    const scope = randomUUID()
    const storage = createPostgresStorage(pool, { scope })
    await createAdmin(storage).catalog.apply(catalog())
    const ctx = { pool, scope, storage, clock, actor: 'owner', outbox: ['calendar'] }
    const single = () => bookingsFor(ctx, 'other').create({ key: 'single', plan: visits([{
      ...stage, resource: 'staff1', startTime: '2032-01-07T09:00:00Z',
    }]) })
    async function counts() {
      const tables = ['claims', 'allocations', 'commands', 'events', 'deliveries']
      const sql = [...tables.map(table => 'reserve_core.' + table), 'reserve_series.creations']
        .map(table => '(SELECT count(*)::int FROM ' + table + ' WHERE scope=$1)').join(',')
      return (await pool.query({ text: 'SELECT ' + sql, values: [scope], rowMode: 'array' })).rows[0]
    }
    return { ctx, counts, single }
  }

  await t.test('the series journal and member bookings use one snapshot of scope and actor', async () => {
    const { ctx } = await setup()
    let actors = 0, scopes = 0
    const result = await createSeries({
      ...ctx,
      get actor() { return ++actors === 1 ? ctx.actor : 'other' },
      get scope() { scopes++; return ctx.scope },
    }, input)
    assert.deepEqual([actors, scopes], [1, 1])
    assert.deepEqual(await createSeries(ctx, input), result)
    const ref = { seriesId: result.seriesId }
    assert.equal((await getSeries(ctx, ref)).occurrences.length, input.rule.count)
    await assert.rejects(getSeries({ ...ctx, actor: 'other' }, ref), { code: 'not_found' })
    for (const { receipt } of result.occurrences)
      assert.equal((await ctx.storage.claim(receipt.id)).actor, ctx.actor)
  })

  await t.test('single occurrence moves recheck pending expiry after the booking write', async () => {
    const { ctx, counts } = await setup()
    const settings = { pendingMs: 1000 }
    const { seriesId } = await createSeries({ ...ctx, settings }, input)
    const before = await counts()
    const command = { seriesId, key: 'move', index: 1, revision: 1, bookingRevision: 1,
      action: 'reschedule', startTime: '2032-01-06T11:00:00Z' }
    let now = clock()
    const options = { ...ctx, settings, clock: () => now, observe(event) {
      if (event.operation === 'bookings.reschedule') now = clock() + 1000
    } }
    await assert.rejects(changeOccurrence(options, command),
      { code: 'pending_expired', status: 409, occurrence: 1 })
    assert.deepEqual(await counts(), before)
    const series = await getSeries(ctx, { seriesId })
    assert.equal(series.revision, 1)
    assert.equal(series.occurrences[1].booking.revision, 1)
    const result = await changeOccurrence({ ...ctx, settings, clock: () => clock() + 999 }, command)
    assert.equal(result.receipt.expiresAt, clock() + 1000)
    assert.deepEqual(await changeOccurrence(options, command), result)
  })

  await t.test('a pending deadline crossed during a batch move invalidates preview and commit', async () => {
    const { ctx, counts } = await setup()
    const config = { settings: { pendingMs: 1000 }, constraints: { maxActivePerOwner: 3 } }
    const { seriesId, occurrences } = await createSeries({ ...ctx, ...config }, input)
    const before = await counts()
    let now = clock()
    const options = { ...ctx, ...config, clock: () => now, policies: {
      transition: [{
        code: 'late_move', actions: ['reschedule'], allows: ({ claim }) => {
          if (claim.id === occurrences.at(-1).receipt.id) now += 1000
          return true
        },
      }],
    } }
    const move = { seriesId, shift: { time: '11:00' } }
    const preview = await previewSeriesMove(options, move)
    assert.equal(preview.available, false)
    assert.deepEqual(preview.occurrences.map(o => o.reason), Array(3).fill('pending_expired'))
    now = clock()
    const command = { ...preview.command, key: 'move' }
    await assert.rejects(rescheduleSeries(options, command), { code: 'pending_expired', occurrence: 0 })
    assert.deepEqual(await counts(), before)
    assert.equal((await getSeries(ctx, { seriesId })).revision, 1)
    const timely = { ...ctx, ...config, clock: () => clock() + 999 }
    const result = await rescheduleSeries(timely, command)
    assert.deepEqual(result.occurrences.map(o => o.receipt.expiresAt), Array(3).fill(clock() + 1000))
    assert.deepEqual(await rescheduleSeries(options, command), result)
  })

  await t.test('an out-of-range clock after the last visit rolls back the entire series', async () => {
    const { ctx, counts } = await setup()
    for (const invalid of [-8_640_000_000_000_001, 8_640_000_000_000_001]) {
      let now = clock(), created = 0
      const options = { ...ctx, clock: () => now, observe(event) {
        if (event.operation === 'bookings.create' && ++created === rule.count) now = invalid
      } }
      await assert.rejects(createSeries(options, input), { code: 'invalid_clock', status: 400 })
      assert.equal(created, rule.count)
      assert.deepEqual(await counts(), [0, 0, 0, 0, 0, 0])
    }
    const result = await createSeries(ctx, input)
    const replay = { ...ctx, clock: () => assert.fail('replay must not consult the clock') }
    assert.deepEqual(await createSeries(replay, input), result)
  })

  async function expireDuringCheckout(ctx, counts, settings, advance) {
    let now = clock()
    const options = { ...ctx, settings, clock: () => now, observe(event) {
      if (event.operation === 'bookings.create') now = advance(now)
    } }
    await assert.rejects(createSeries(options, input), { code: 'past', occurrence: 0 })
    assert.deepEqual(await counts(), [0, 0, 0, 0, 0, 0])
    return options
  }

  await t.test('short pending timeout cannot leave a partially expired series at commit', async () => {
    const { ctx, counts } = await setup()
    const settings = { pendingMs: 1000 }
    await expireDuringCheckout(ctx, counts, settings, now => now + 500)
    const created = await createSeries({ ...ctx, settings }, input)
    assert.deepEqual(created.occurrences.map(o => o.receipt.expiresAt), Array(3).fill(clock() + 1000))
  })

  await t.test('a first visit expiring during checkout rolls back the entire series', async () => {
    const { ctx, counts } = await setup()
    const options = await expireDuringCheckout(ctx, counts, { pendingUntil: 'start' }, () => Date.parse(stage.startTime))
    const created = await createSeries(ctx, input)
    assert.deepEqual(await createSeries(options, input), created)
  })

  for (const moving of [false, true]) {
    const action = moving ? 'reschedule' : 'cancel'
    await t.test(action + ' rechecks the plugin notice window when the last visit finishes', async () => {
      const { ctx, counts } = await setup()
      const { seriesId, occurrences } = await createSeries(ctx, input)
      const before = await counts()
      const preview = moving
        ? await previewSeriesMove(ctx, { seriesId, shift: { time: '11:00' } })
        : await previewCancellation(ctx, { seriesId })
      const command = { ...preview.command, key: 'batch' }
      const deadline = Date.parse(stage.startTime) - 3600000
      let now = deadline
      const field = moving ? 'rescheduleNoticeMinutes' : 'cancellationNoticeMinutes'
      const notice = minutes => ({ name: 'notice', constraints: { [field]: minutes } })
      const plugins = [notice(60), { name: 'clinic', policies: {
        transition: [{
          code: 'advance_clock', actions: [action], allows: ({ claim }) => {
            if (claim.id === occurrences.at(-1).receipt.id) {
              now = deadline + 1
              // Replacing the host configuration must not relax the in-flight deadline.
              plugins[0] = notice(0)
            }
            return true
          },
        }],
      } }]
      const run = moving ? rescheduleSeries : cancelSeries
      await assert.rejects(run({ ...ctx, plugins, clock: () => now }, command), { code: 'notice_required' })
      assert.deepEqual(await counts(), before)
      assert.equal((await getSeries(ctx, { seriesId })).revision, 1)
      plugins[0] = notice(60)
      const result = await run({ ...ctx, plugins, clock: () => deadline }, command)
      assert.equal(result.revision, 2)
    })
  }

  await t.test('move preview rechecks the first included visit after evaluating the last', async () => {
    const { ctx, counts } = await setup()
    const { seriesId, occurrences } = await createSeries(ctx, input)
    const before = await counts()
    const source = Date.parse(occurrences[1].startTime)
    const destination = source + 3600000
    for (const [days, hours, finish, expected] of [
      [0, 1, source - 3600000, undefined],
      [0, 1, source - 3600000 + 1, 'notice_required'],
      [0, 0, source, 'stale_revision'],
      [-1, 0, destination - 86400000, 'stale_revision'],
    ]) {
      let now = source - 2 * 86400000
      const options = { ...ctx, clock: () => now, plugins: [
        { name: 'move', constraints: { rescheduleNoticeMinutes: hours * 60 } },
        { name: 'clinic', policies: {
          transition: [{
            code: 'late_read', actions: ['reschedule'], allows: ({ claim }) => {
              if (claim.id === occurrences[2].receipt.id) now = finish
              return true
            },
          }],
        } },
      ] }
      const shift = { time: '10:00', days }
      const result = await previewSeriesMove(options, { seriesId, fromIndex: 1, shift })
      assert.equal(now, finish)
      assert.equal(result.available, !expected)
      assert.deepEqual(result.occurrences.map(row => [row.index, row.reason]), [[1, expected], [2, undefined]])
    }
    assert.deepEqual(await counts(), before)
    assert.equal((await getSeries(ctx, { seriesId })).revision, 1)
  })

  await t.test('a last-slot collision after a clean preview rolls back visits, commands and outbox', async () => {
    const { ctx, single, counts } = await setup()
    assert.equal((await previewAvailability(ctx, input)).available, true)
    await single()
    const before = await counts()
    await assert.rejects(createSeries(ctx, input), { code: 'slot_taken', occurrence: 2 })
    assert.deepEqual(await counts(), before)
    const result = await createSeries(ctx, { ...input, rule: { ...rule, exclude: ['2032-01-07'] } })
    assert.deepEqual(result.occurrences.map(row => row.index), [0, 1])
  })

  await t.test('parallel retries return the same visits and preserve original indices', async () => {
    const { ctx, counts } = await setup()
    const request = { ...input, key: 'series "a", 01', rule: { ...rule, exclude: ['2032-01-06'] } }
    const [a, b] = await Promise.all([createSeries(ctx, request), createSeries(ctx, request)])
    assert.deepEqual(a, b)
    assert.deepEqual(a.occurrences.map(row => row.index), [0, 2])
    for (const row of a.occurrences) {
      const claim = await ctx.storage.claim(row.receipt.id)
      assert.equal(claim.lines[0].startTime, row.startTime)
    }
    assert.deepEqual(await createSeries(ctx, { ...request, rule: { ...request.rule, interval: 1 } }), a)
    await assert.rejects(createSeries(ctx, { ...input, key: request.key }), { code: 'key_reused' })
    await assert.rejects(createSeries({ ...ctx, actor: 'other' }, request), { code: 'slot_taken' })
    assert.deepEqual(await counts(), [2, 4, 2, 2, 2, 1])
    const other = await setup()
    assert.notEqual((await createSeries(other.ctx, request)).seriesId, a.seriesId)
  })

  await t.test('two series and a standalone visit compete for the same pool', async () => {
    const { ctx, single, counts } = await setup()
    const results = await Promise.allSettled([
      createSeries(ctx, input), createSeries(ctx, { ...input, key: 'second' }), single(),
    ])
    const failures = results.filter(r => r.status === 'rejected')
    assert.deepEqual(failures.map(r => r.reason.code), ['slot_taken', 'slot_taken'])
    assert.deepEqual(await counts(), results[2].status === 'fulfilled'
      ? [1, 2, 1, 1, 1, 0] : [3, 6, 3, 3, 3, 1])
  })

  await t.test('concurrent series serialize owner quotas and report the outer rollback once', async () => {
    const { ctx, counts } = await setup()
    const operations = [], transactions = []
    const meter = {
      createCounter: name => ({ add(value, labels) {
        if (name === 'reserve.operations') operations.push(labels)
        if (name === 'reserve.transactions') transactions.push(labels.status)
      } }),
      createHistogram: () => ({ record() {} }),
    }
    let reads = 0
    const options = { ...ctx, constraints: { maxActivePerOwner: 5 },
      pool: afterQuery(sql => { if (sql.includes("c.body->>'actor'")) reads++ }),
      observe: createReserveMetrics(meter), onTransaction: createTransactionMetrics(meter) }
    const results = await Promise.allSettled([
      createSeries(options, input),
      createSeries(options, { ...input, key: 'other', rule: { ...rule, time: '11:00' } }),
    ])
    const failures = results.filter(r => r.status === 'rejected')
    assert.deepEqual(failures.map(({ reason }) => [reason.code, reason.occurrence]), [['owner_limit', 2]])
    assert.deepEqual(await counts(), [3, 6, 3, 3, 3, 1])
    assert.equal(reads, 2)
    assert.equal(operations.filter(row => row.joined === 'true' && row.outcome === 'success').length, 5)
    assert.deepEqual(transactions.sort(), ['committed', 'rolled_back'])
  })

  for (const reason of ['slot_taken', 'owner_limit']) {
    await t.test('a clock rewind during checkout still enforces ' + reason, async () => {
      const { ctx, counts } = await setup()
      const reserve = createReserve({ storage: () => ctx.storage, clock, settings: { holdMs: 1000 } })
      const api = reserve.forRequest({ scope: ctx.scope, principal: ctx.actor })
      const quota = reason === 'owner_limit'
      const plan = quota ? visits([{ ...stage, startTime: '2032-01-05T13:00Z' }]) : input.plan
      const hold = await api.holds.create({ key: 'hold', plan })
      const before = await counts()
      let now = hold.expiresAt
      const observed = afterQuery(sql => {
        if (sql.includes(quota ? "c.body->>'actor'" : 'FROM reserve_core.allocations')) now = hold.expiresAt - 1
      })
      const options = { ...ctx, pool: observed, clock: () => now, constraints: quota ? { maxActivePerOwner: 1 } : {} }
      await assert.rejects(createSeries(options, { ...input, rule: { ...rule, count: 1 } }), { code: reason, occurrence: 0 })
      assert.deepEqual(await counts(), before)
    })
  }

  await t.test('cached owner activity expires during creation and replay needs no quota read', async () => {
    const { ctx, counts } = await setup()
    const constraints = { maxActivePerOwner: 3 }
    const reserve = createReserve({ storage: () => ctx.storage, clock, constraints, settings: { holdMs: 1000 } })
    const api = reserve.forRequest({ scope: ctx.scope, principal: ctx.actor })
    const hold = await api.holds.create({
      key: 'hold', plan: visits([{ ...stage, startTime: '2032-01-05T13:00Z' }]),
    })
    await assert.rejects(createSeries({ ...ctx, constraints }, input), { code: 'owner_limit', occurrence: 2 })
    assert.equal((await counts())[0], 1)
    let now = clock(), reads = 0
    const options = { ...ctx, constraints, clock: () => now,
      pool: afterQuery(sql => { if (sql.includes("c.body->>'actor'")) reads++ }),
      observe(event) { if (event.outcome === 'success') now = hold.expiresAt },
      onTransaction() { throw Error('diagnostics offline') },
    }
    const saved = await createSeries(options, input)
    assert.deepEqual(await createSeries(options, input), saved)
    assert.equal((await counts())[0], 4)
    assert.equal(reads, 1)
  })

  await t.test('owner quota and missing provider coverage abort all writes', async () => {
    const { ctx, counts } = await setup()
    await assert.rejects(createSeries({ ...ctx, constraints: { maxActivePerOwner: 2 } }, input),
      { code: 'owner_limit', occurrence: 2 })
    const source = { code: 'calendar', version: 'v1', maxAgeMs: 1000, asOf: clock(), intervals: [],
      coverage: { from: Date.parse(rule.first), to: Date.parse('2032-01-07') } }
    await assert.rejects(createSeries({ ...ctx, constraints: { requiredCalendars: [{ code: source.code, maxAgeMs: source.maxAgeMs }] }, providers: [source] }, input),
      { code: 'calendar_unavailable', occurrence: 2 })
    assert.deepEqual(await counts(), [0, 0, 0, 0, 0, 0])
  })

  await t.test('a later step of the first booking can block the second occurrence', async () => {
    const { ctx, counts } = await setup()
    const plan = visits([stage, { ...stage, resource: 'staff1', startTime: '2032-01-06T09:00Z' }])
    await assert.rejects(createSeries(ctx, { ...input, plan }), { code: 'slot_taken', occurrence: 1 })
    assert.deepEqual(await counts(), [0, 0, 0, 0, 0, 0])
    const request = { ...input, plan, rule: { ...rule, exclude: ['2032-01-06'] } }
    const result = await createSeries(ctx, request)
    assert.deepEqual(await counts(), [2, 8, 2, 2, 2, 1])
    const last = await ctx.storage.claim(result.occurrences[1].receipt.id)
    assert.equal(last.plan.steps[1].startTime, '2032-01-08T09:00:00.000Z')
  })

  await t.test('replay after cancellation returns the original receipt without resurrecting a booking', async () => {
    const { ctx, counts } = await setup()
    const original = await createSeries(ctx, input)
    const { id, revision } = original.occurrences[1].receipt
    await bookingsFor(ctx).cancel({ id, revision, key: 'cancel' })
    const before = await counts()
    assert.deepEqual(await createSeries(ctx, input), original)
    assert.equal((await ctx.storage.claim(id)).status, 'cancelled')
    assert.deepEqual(await counts(), before)
  })

  await t.test('100 visits across Warsaw DST keep local time and create one event per visit', async () => {
    const { ctx, counts } = await setup()
    const timeZone = 'Europe/Warsaw'
    let calls = 0
    const observed = { ...ctx, timezone: timeZone, pool: afterQuery(() => { calls++ }) }
    const result = await createSeries(observed, {
      ...input, rule: { ...rule, timeZone, count: 100 },
    })
    assert.equal(result.occurrences.length, 100)
    assert.equal(result.occurrences[0].startTime, '2032-01-05T08:00:00.000Z')
    assert.equal(result.occurrences[99].startTime, '2032-04-13T07:00:00.000Z')
    assert.equal(new Set(result.occurrences.map(row => row.receipt.id)).size, 100)
    assert.deepEqual(await counts(), [100, 200, 100, 100, 100, 1])
    // Include transaction control. Locking and reading queues cost two calls per series.
    const writes = { create: calls }
    const move = await previewSeriesMove(observed, { seriesId: result.seriesId, shift: { time: '11:00' } })
    calls = 0
    await rescheduleSeries(observed, { ...move.command, key: 'move' })
    writes.reschedule = calls
    const cancel = await previewCancellation(observed, { seriesId: result.seriesId })
    calls = 0
    await cancelSeries(observed, { ...cancel.command, key: 'cancel' })
    writes.cancel = calls
    assert.deepEqual(await counts(), [100, 0, 300, 300, 300, 1])
    for (const [operation, budget] of Object.entries({ create: 410, reschedule: 513, cancel: 412 })) {
      assert.ok(writes[operation] <= budget, operation + ' used ' + writes[operation] + ' queries')
    }
    t.diagnostic('100-visit SQL calls ' + JSON.stringify(writes))
  })

  await t.test('move and cancel preserve original dates, excluded indices and replay receipts', async () => {
    const { ctx, counts } = await setup()
    const original = await createSeries(ctx, { ...input, rule: { ...rule, exclude: ['2032-01-06'] } })
    const { seriesId } = original
    const before = await getSeries(ctx, { seriesId })
    const move = { seriesId, key: 'move', index: 2, revision: 1, bookingRevision: 1,
      action: 'reschedule', startTime: '2032-01-08T11:00+01:00' }
    await assert.rejects(changeOccurrence(ctx, { ...move, index: 1 }), { code: 'not_found' })
    const [a, b] = await Promise.all([changeOccurrence(ctx, move), changeOccurrence(ctx, move)])
    assert.deepEqual(a, b)
    const moved = await getSeries(ctx, { seriesId })
    assert.deepEqual(moved.occurrences[0], before.occurrences[0])
    const last = moved.occurrences[1]
    assert.equal(last.index, 2)
    assert.equal(last.day, '2032-01-07')
    assert.equal(last.originalStartTime, original.occurrences[1].startTime)
    assert.equal(last.booking.plan.steps[0].startTime, '2032-01-08T10:00:00.000Z')
    assert.equal(last.booking.id, original.occurrences[1].receipt.id)
    assert.equal(moved.revision, 2)
    const cancel = { seriesId, key: 'cancel', index: 2, revision: 2, bookingRevision: 2, action: 'cancel' }
    await changeOccurrence(ctx, cancel)
    const final = await getSeries(ctx, { seriesId })
    assert.equal(final.revision, 3)
    assert.equal(final.occurrences[1].booking.status, 'cancelled')
    const after = await counts()
    assert.equal(after[3], 4)
    assert.equal(after[4], 4)
    assert.deepEqual(await changeOccurrence(ctx, { ...move, startTime: '2032-01-08T10:00Z' }), a)
    await assert.rejects(changeOccurrence(ctx, { ...cancel, key: move.key }), { code: 'key_reused' })
    assert.deepEqual(await getSeries(ctx, { seriesId }), final)
    assert.deepEqual(await counts(), after)
  })

  await t.test('concurrent changes based on one revision have a single winner', async () => {
    const { ctx } = await setup()
    const { seriesId } = await createSeries(ctx, input)
    const results = await Promise.allSettled([0, 1].map(index => changeOccurrence(ctx, {
      seriesId, index, key: 'cancel-' + index, revision: 1, bookingRevision: 1, action: 'cancel',
    })))
    assert.deepEqual(results.filter(r => r.status === 'rejected').map(r => r.reason.code), ['stale_revision'])
    const current = await getSeries(ctx, { seriesId })
    assert.equal(current.revision, 2)
    assert.equal(current.occurrences.filter(row => row.booking.status === 'cancelled').length, 1)
  })

  await t.test('scope and owner guard reads and retries, failed moves leave no changes', async () => {
    const { ctx, counts } = await setup()
    const { seriesId } = await createSeries(ctx, input)
    const move = { seriesId, index: 0, key: 'move', action: 'reschedule', revision: 1,
      bookingRevision: 1, startTime: '2032-01-06T09:00Z' }
    const before = await counts()
    await assert.rejects(changeOccurrence(ctx, move), { code: 'slot_taken' })
    assert.deepEqual(await counts(), before)
    assert.equal((await getSeries(ctx, { seriesId })).revision, 1)
    move.startTime = '2032-01-06T11:00Z'
    await changeOccurrence(ctx, move)
    for (const other of [{ ...ctx, actor: 'other' }, (await setup()).ctx]) {
      await assert.rejects(getSeries(other, { seriesId }), { code: 'not_found' })
      await assert.rejects(changeOccurrence(other, move), { code: 'not_found' })
    }
  })

  await t.test('standalone edits invalidate the booking revision even with a current series revision', async () => {
    const { ctx } = await setup()
    const { seriesId, occurrences } = await createSeries(ctx, input)
    await bookingsFor(ctx).reschedule({ key: 'single', id: occurrences[0].receipt.id,
      revision: 1, startTime: '2032-01-05T11:00Z' })
    await assert.rejects(changeOccurrence(ctx, { seriesId, index: 0, key: 'cancel',
      action: 'cancel', revision: 1, bookingRevision: 1 }), { code: 'stale_revision' })
    const current = await getSeries(ctx, { seriesId })
    assert.equal(current.revision, 1)
    assert.equal(current.occurrences[0].booking.revision, 2)
  })

  await t.test('cancel a suffix from an excluded index, preserving moves and prior cancellations', async () => {
    const { ctx, counts } = await setup()
    const { seriesId } = await createSeries(ctx, { ...input, rule: {
      ...rule, count: 6, exclude: ['2032-01-06'],
    } })
    await changeOccurrence(ctx, { seriesId, key: 'move', index: 2, revision: 1, bookingRevision: 1,
      action: 'reschedule', startTime: '2032-01-07T11:00Z' })
    await changeOccurrence(ctx, { seriesId, key: 'remove', index: 3, revision: 2, bookingRevision: 1,
      action: 'cancel' })
    const before = await getSeries(ctx, { seriesId })
    const { command, skipped } = await previewCancellation(ctx, { seriesId, fromIndex: 1 })
    assert.deepEqual(skipped, [{ index: 2, reason: 'exception' }, { index: 3, reason: 'cancelled' }])
    assert.deepEqual(command.targets.map(row => row.index), [4, 5])
    const request = { ...command, key: 'suffix' }
    const [a, b] = await Promise.all([cancelSeries(ctx, request), cancelSeries(ctx, request)])
    assert.deepEqual(a, b)
    assert.equal(a.revision, 4)
    assert.deepEqual(a.occurrences.map(row => row.index), [4, 5])
    const after = await getSeries(ctx, { seriesId })
    assert.deepEqual(after.occurrences.slice(0, 3), before.occurrences.slice(0, 3))
    assert.ok(after.occurrences.slice(3).every(row => row.booking.status === 'cancelled'))
    assert.deepEqual((await counts()).slice(2), [9, 9, 9, 1])
    await assert.rejects(cancelSeries(ctx, { ...request, fromIndex: 0 }), { code: 'key_reused' })
    await assert.rejects(cancelSeries({ ...ctx, actor: 'other' }, request), { code: 'not_found' })
    const empty = await previewCancellation(ctx, { seriesId, fromIndex: 1 })
    await assert.rejects(cancelSeries(ctx, { ...empty.command, key: 'again' }), { code: 'no_eligible_occurrences' })
    assert.deepEqual(await getSeries(ctx, { seriesId }), after)
  })

  await t.test('whole series includes confirmed visits but never a started visit', async () => {
    const { ctx } = await setup()
    const { seriesId, occurrences } = await createSeries(ctx, input)
    for (const { receipt, index } of occurrences.slice(0, 2)) {
      await bookingsFor(ctx).confirm({ id: receipt.id, revision: 1, key: 'confirm-' + index })
    }
    const later = { ...ctx, clock: () => Date.parse(stage.startTime) }
    const { command, skipped } = await previewCancellation(later, { seriesId })
    assert.deepEqual(skipped, [{ index: 0, reason: 'started' }])
    assert.deepEqual(command.targets, [{ index: 1, revision: 2 }, { index: 2, revision: 1 }])
    await cancelSeries(later, { ...command, key: 'all' })
    const result = await getSeries(later, { seriesId })
    assert.deepEqual(result.occurrences.map(row => row.booking.status), ['confirmed', 'cancelled', 'cancelled'])
  })

  await t.test('last visit policy refusal rolls back all cancellations, events and command keys', async () => {
    const { ctx, counts } = await setup()
    const { seriesId, occurrences } = await createSeries(ctx, input)
    const { command } = await previewCancellation(ctx, { seriesId })
    const request = { ...command, key: 'all' }
    const plugins = [{ name: 'clinic', policies: {
      transition: [{
        code: 'protected', actions: ['cancel'], allows: ({ claim }) => claim.id !== occurrences[2].receipt.id,
      }],
    } }]
    const before = await counts()
    await assert.rejects(cancelSeries({ ...ctx, plugins }, request), { code: 'transition_denied', occurrence: 2 })
    assert.deepEqual(await counts(), before)
    assert.deepEqual((await previewCancellation(ctx, { seriesId })).command, command)
    assert.equal((await cancelSeries(ctx, request)).occurrences.length, 3)
  })

  await t.test('incomplete snapshots and intervening standalone moves abort the whole command', async () => {
    const { ctx, counts } = await setup()
    const { seriesId, occurrences } = await createSeries(ctx, input)
    const { command } = await previewCancellation(ctx, { seriesId })
    const request = { ...command, key: 'all' }
    await assert.rejects(cancelSeries(ctx, { ...request, targets: command.targets.slice(0, 2) }),
      { code: 'stale_revision', occurrence: 2 })
    await bookingsFor(ctx).reschedule({ id: occurrences[2].receipt.id, revision: 1,
      key: 'move', startTime: '2032-01-07T11:00Z' })
    const before = await counts()
    await assert.rejects(cancelSeries(ctx, request), { code: 'stale_revision', occurrence: 2 })
    assert.deepEqual(await counts(), before)
    const preview = await previewCancellation(ctx, { seriesId })
    assert.deepEqual(preview.skipped, [{ index: 2, reason: 'exception' }])
    assert.deepEqual(preview.command.targets, command.targets.slice(0, 2))
  })

  await t.test('a batch racing a single edit commits exactly one series revision', async () => {
    const { ctx } = await setup()
    const { seriesId } = await createSeries(ctx, input)
    const { command } = await previewCancellation(ctx, { seriesId })
    const results = await Promise.allSettled([
      cancelSeries(ctx, { ...command, key: 'all' }),
      changeOccurrence(ctx, { seriesId, index: 1, revision: 1, bookingRevision: 1,
        key: 'move', action: 'reschedule', startTime: '2032-01-06T11:00Z' }),
    ])
    assert.deepEqual(results.filter(r => r.status === 'rejected').map(r => r.reason.code), ['stale_revision'])
    const current = await getSeries(ctx, { seriesId })
    assert.equal(current.revision, 2)
    assert.equal(current.occurrences.filter(row => row.booking.status === 'cancelled').length,
      results[0].status === 'fulfilled' ? 3 : 0)
  })

  await t.test('earliest visit starting while the final cancellation runs rolls back the batch', async () => {
    const { ctx, counts } = await setup()
    const plan = visits([{ ...stage, startTime: '2032-01-05T11:00Z' }, stage])
    const { seriesId, occurrences } = await createSeries(ctx, { ...input, plan })
    const { command } = await previewCancellation(ctx, { seriesId })
    const before = await counts()
    let now = clock()
    const plugins = [{ name: 'clinic', policies: {
      transition: [{
        code: 'advance_clock', actions: ['cancel'], allows: ({ claim }) => {
          if (claim.id === occurrences[2].receipt.id) now = Date.parse(stage.startTime)
          return true
        },
      }],
    } }]
    await assert.rejects(cancelSeries({ ...ctx, clock: () => now, plugins }, { ...command, key: 'all' }),
      { code: 'stale_revision' })
    assert.deepEqual(await counts(), before)
    assert.deepEqual((await previewCancellation(ctx, { seriesId })).command, command)
  })

  await t.test('batch moves compare ordered revisions and normalized destinations before writing', async () => {
    const { ctx, counts } = await setup()
    const { seriesId } = await createSeries(ctx, input)
    const { command } = await previewSeriesMove(ctx, { seriesId, shift: { time: '11:00' } })
    const request = { ...command, key: 'move' }
    const before = await counts()
    const [first, ...rest] = command.targets
    for (const targets of [
      command.targets.toReversed(),
      [{ ...first, revision: first.revision + 1 }, ...rest],
      [{ ...first, startTime: '2032-01-05T11:01Z' }, ...rest],
    ]) {
      await assert.rejects(rescheduleSeries(ctx, { ...request, targets }), { code: 'stale_revision' })
      assert.deepEqual(await counts(), before)
    }
    const targets = [{ ...first, startTime: '2032-01-05T12:00+01:00' }, ...rest]
    const result = await rescheduleSeries(ctx, { ...request, targets })
    assert.equal(result.occurrences[0].startTime, first.startTime)
    assert.deepEqual(await rescheduleSeries(ctx, request), result)
  })

  await t.test('shift into vacated visits, replay once, move back and cancel without creating exceptions', async () => {
    const { ctx, counts } = await setup()
    const { seriesId, occurrences } = await createSeries(ctx, input)
    const before = await counts()
    const preview = await previewSeriesMove(ctx, { seriesId, shift: { days: 1, time: '09:00' } })
    assert.deepEqual(await counts(), before)
    assert.equal(preview.available, true)
    assert.equal(preview.occurrences[0].startTime, occurrences[1].startTime)
    const request = { ...preview.command, key: 'later' }
    const [a, b] = await Promise.all([rescheduleSeries(ctx, request), rescheduleSeries(ctx, request)])
    assert.deepEqual(a, b)
    assert.equal(a.revision, 2)
    assert.deepEqual(await counts(), [3, 6, 6, 6, 6, 1])
    const moved = await getSeries(ctx, { seriesId })
    for (const row of moved.occurrences) {
      assert.equal(row.exception, false)
      assert.equal(row.booking.id, occurrences[row.index].receipt.id)
      assert.equal(row.booking.plan.steps[0].startTime, preview.occurrences[row.index].startTime)
    }
    const back = await previewSeriesMove(ctx, { seriesId, shift: { days: -1, time: '09:00' } })
    assert.equal(back.available, true)
    await rescheduleSeries(ctx, { ...back.command, key: 'earlier' })
    assert.deepEqual(await rescheduleSeries(ctx, request), a)
    await assert.rejects(rescheduleSeries(ctx, { ...request, shift: { time: '11:00' } }), { code: 'key_reused' })
    const cancel = await previewCancellation(ctx, { seriesId })
    assert.equal(cancel.command.targets.length, 3)
    assert.equal((await cancelSeries(ctx, { ...cancel.command, key: 'all' })).revision, 4)
  })

  await t.test('late collision on a required shared resource rolls back moves and outbox', async () => {
    const { ctx, counts, single } = await setup()
    const { seriesId } = await createSeries(ctx, { ...input, rule: { ...rule, count: 2 } })
    const move = { seriesId, shift: { days: 1, time: '09:00' } }
    const { command, available } = await previewSeriesMove(ctx, move)
    assert.equal(available, true)
    await single()
    const before = await counts()
    const conflict = await previewSeriesMove(ctx, move)
    assert.equal(conflict.available, false)
    assert.equal(conflict.occurrences[1].reason, 'slot_taken')
    await assert.rejects(rescheduleSeries(ctx, { ...command, key: 'later' }), { code: 'slot_taken', occurrence: 1 })
    assert.deepEqual(await counts(), before)
    assert.equal((await getSeries(ctx, { seriesId })).revision, 1)
    assert.deepEqual((await previewSeriesMove(ctx, move)).command, command)
  })

  await t.test('suffix respects exclusions, individual edits, cancellations and stale snapshots', async () => {
    const { ctx, counts } = await setup()
    const { seriesId, occurrences } = await createSeries(ctx, { ...input, rule: {
      ...rule, count: 6, exclude: ['2032-01-06'],
    } })
    await changeOccurrence(ctx, { seriesId, index: 2, key: 'single-move', revision: 1, bookingRevision: 1,
      action: 'reschedule', startTime: '2032-01-07T10:00Z' })
    await changeOccurrence(ctx, { seriesId, index: 3, key: 'single-cancel', revision: 2, bookingRevision: 1,
      action: 'cancel' })
    const move = { seriesId, fromIndex: 1, shift: { time: '12:00' } }
    const { command, skipped } = await previewSeriesMove(ctx, move)
    assert.deepEqual(skipped, [{ index: 2, reason: 'exception' }, { index: 3, reason: 'cancelled' }])
    assert.deepEqual(command.targets.map(row => row.index), [4, 5])
    const request = { ...command, key: 'move' }
    await assert.rejects(rescheduleSeries(ctx, { ...request, targets: command.targets.slice(1) }), { code: 'stale_revision' })
    await bookingsFor(ctx).confirm({ id: occurrences.at(-1).receipt.id, revision: 1, key: 'confirm' })
    const before = await counts()
    await assert.rejects(rescheduleSeries(ctx, request), { code: 'stale_revision' })
    assert.deepEqual(await counts(), before)
    const fresh = await previewSeriesMove(ctx, move)
    await rescheduleSeries(ctx, { ...fresh.command, key: 'move' })
    const again = await previewSeriesMove(ctx, move)
    assert.equal(again.available, false)
    assert.deepEqual(again.skipped, [...skipped, { index: 4, reason: 'unchanged' }, { index: 5, reason: 'unchanged' }])
    const mixed = await previewSeriesMove(ctx, { seriesId, shift: { time: '09:00' } })
    assert.deepEqual(mixed.skipped, [{ index: 0, reason: 'unchanged' }, ...skipped])
    assert.deepEqual(mixed.command.targets.map(row => row.index), [4, 5])
    assert.equal('moves' in mixed, false)
    assert.equal((await getSeries(ctx, { seriesId })).occurrences[0].booking.revision, 1)
  })

  await t.test('local day shifts across Warsaw DST preserve multi-step offsets and detect gaps', async () => {
    const { ctx } = await setup()
    const timeZone = 'Europe/Warsaw'
    const options = { ...ctx, timezone: timeZone }
    const plan = visits([stage, { ...stage, startTime: '2032-01-05T11:00Z' }])
    const { seriesId } = await createSeries(options, { ...input, plan, rule: { ...rule, timeZone, first: '2032-03-26' } })
    await assert.rejects(previewSeriesMove(options, { seriesId, shift: { days: 1, time: '02:30' } }),
      { message: 'invalid local start 2032-03-28', occurrence: 1 })
    const handle = createSeriesHandler({ resolveContext: () => options })
    const sdk = createSeriesClient({ baseURL: 'https://clinic.test/api',
      fetch: (url, init) => handle(new Request(url, init)) })
    await assert.rejects(sdk.previewMove({ seriesId, fromIndex: 1, shift: { days: 1, time: '02:30' } }),
      { code: 'invalid_rule', status: 400, occurrence: 1 })
    const preview = await previewSeriesMove(options, { seriesId, shift: { days: 1, time: '10:00' } })
    assert.equal(preview.available, true)
    assert.deepEqual(preview.occurrences.map(row => row.startTime), [
      '2032-03-27T09:00:00.000Z', '2032-03-28T08:00:00.000Z', '2032-03-29T08:00:00.000Z',
    ])
    await rescheduleSeries(options, { ...preview.command, key: 'dst' })
    const current = await getSeries(options, { seriesId })
    assert.equal(current.occurrences[1].booking.plan.steps[1].startTime, '2032-03-28T10:00:00.000Z')
  })

  await t.test('proposed visits compete with one another in preview and during commit', async () => {
    const { ctx, counts } = await setup()
    const { seriesId } = await createSeries(ctx, { ...input, rule: { ...rule, count: 2 } })
    const first = await previewSeriesMove(ctx, { seriesId, fromIndex: 1, shift: { days: -1, time: '11:00' } })
    await rescheduleSeries(ctx, { ...first.command, key: 'same-day' })
    const before = await counts()
    const both = await previewSeriesMove(ctx, { seriesId, shift: { time: '12:00' } })
    assert.deepEqual(both.occurrences.map(row => row.available), [true, false])
    assert.equal(both.occurrences[1].reason, 'slot_taken')
    await assert.rejects(rescheduleSeries(ctx, { ...both.command, key: 'overlap' }),
      { code: 'slot_taken', occurrence: 1 })
    assert.deepEqual(await counts(), before)
    assert.equal((await getSeries(ctx, { seriesId })).revision, 2)
  })

  await t.test('concurrent cancellation and bulk move cannot overwrite one another', async () => {
    const { ctx, counts } = await setup()
    const { seriesId } = await createSeries(ctx, input)
    const move = await previewSeriesMove(ctx, { seriesId, shift: { time: '11:00' } })
    const cancel = await previewCancellation(ctx, { seriesId })
    const results = await Promise.allSettled([
      rescheduleSeries(ctx, { ...move.command, key: 'later' }),
      cancelSeries(ctx, { ...cancel.command, key: 'cancel' }),
    ])
    assert.deepEqual(results.filter(r => r.status === 'rejected').map(r => r.reason.code), ['stale_revision'])
    const current = await getSeries(ctx, { seriesId })
    assert.equal(current.revision, 2)
    assert.deepEqual((await counts()).slice(2), [6, 6, 6, 1])
    for (const { booking } of current.occurrences) {
      if (results[0].status === 'fulfilled') assert.ok(booking.plan.steps[0].startTime.includes('T11:00'))
      else assert.equal(booking.status, 'cancelled')
    }
  })

  await t.test('provider coverage and busy time apply to the replacement plans', async () => {
    const { ctx, counts } = await setup()
    const { seriesId } = await createSeries(ctx, input)
    const source = { code: 'calendar', version: 'v1', maxAgeMs: 1000, asOf: clock(), coverage: 'complete',
      intervals: [{ resource: 'pool', blockedStart: Date.parse('2032-01-06T11:00Z'),
        blockedEnd: Date.parse('2032-01-06T12:00Z') }] }
    const options = { ...ctx, constraints: { requiredCalendars: [{ code: source.code, maxAgeMs: source.maxAgeMs }] }, providers: [source] }
    const move = { seriesId, shift: { time: '11:00' } }
    const before = await counts()
    const blocked = await previewSeriesMove(options, move)
    assert.deepEqual(blocked.occurrences.map(row => row.available), [true, false, true])
    await assert.rejects(rescheduleSeries(options, { ...blocked.command, key: 'busy' }), { occurrence: 1 })
    const incomplete = { ...options, providers: [{ ...source, intervals: [],
      coverage: { from: Date.parse(rule.first), to: Date.parse('2032-01-07') } }] }
    await assert.rejects(previewSeriesMove(incomplete, move), { code: 'calendar_unavailable', occurrence: 2 })
    await assert.rejects(rescheduleSeries(incomplete, { ...blocked.command, key: 'gap' }),
      { code: 'calendar_unavailable', occurrence: 2 })
    assert.deepEqual(await counts(), before)
  })

  async function delegatedSetup() {
    const { ctx, counts } = await setup()
    const definition = { id: 'consultation', version: 1 }
    const options = { ...ctx, offering: definition.id, definitions: [{
      ...definition, steps: [{ key: 'doctor', serviceId: 'other', assignment: 'least-loaded',
        resources: { anyOf: ['staff0', 'staff1'] } }],
    }] }
    const request = { ...input, autoAssign: 'doctor', plan: {
      ...visits([{ ...stage, service: 'other' }]), definition,
    } }
    const block = (resource, startTime) => bookingsFor(ctx).create({
      key: 'block-' + resource, plan: visits([{ ...stage, service: 'other', resource, startTime }]),
    })
    async function people(seriesId) {
      const current = await getSeries(options, { seriesId })
      return current.occurrences.map(row => row.booking.plan.steps[0].resourceIds[0])
    }
    return { options, request, block, counts, people }
  }

  await t.test('same assignee is re-evaluated at checkout and retained across retries and moves', async () => {
    const { options, request, block, counts, people } = await delegatedSetup()
    const command = { ...request, sameAssignee: true }
    assert.equal((await previewAvailability(options, command)).assignee, 'staff0')
    await block('staff0', '2032-01-07T09:00Z')
    const result = await createSeries(options, command)
    assert.equal(result.assignee, 'staff1')
    const { seriesId } = result
    assert.deepEqual(await people(seriesId), ['staff1', 'staff1', 'staff1'])
    const move = await previewSeriesMove(options, { seriesId, shift: { time: '12:00' } })
    assert.equal(move.available, true)
    await rescheduleSeries(options, { ...move.command, key: 'noon' })
    assert.deepEqual(await people(seriesId), ['staff1', 'staff1', 'staff1'])
    const before = await counts()
    assert.deepEqual(await createSeries(options, command), result)
    await assert.rejects(createSeries(options, request), { code: 'key_reused' })
    assert.deepEqual(await counts(), before)
  })

  await t.test('no common specialist rolls back, separate assignments can move and cancel together', async () => {
    const { options, request, block, counts, people } = await delegatedSetup()
    await block('staff0', '2032-01-05T09:00Z')
    await block('staff1', '2032-01-06T09:00Z')
    const before = await counts()
    const together = { ...request, sameAssignee: true }
    assert.equal((await previewAvailability(options, together)).reason, 'no_common_assignee')
    await assert.rejects(createSeries(options, together), { code: 'no_common_assignee' })
    assert.deepEqual(await counts(), before)
    const preview = await previewAvailability(options, request)
    const result = await createSeries(options, request)
    assert.deepEqual(await createSeries(options, { ...request, sameAssignee: false }), result)
    const { seriesId } = result
    const staff = await people(seriesId)
    assert.deepEqual(staff, ['staff1', 'staff0', 'staff0'])
    assert.deepEqual(staff, preview.occurrences.map(row => row.plan.steps[0].resourceIds[0]))
    const move = await previewSeriesMove(options, { seriesId, shift: { time: '11:00' } })
    await rescheduleSeries(options, { ...move.command, key: 'move' })
    assert.deepEqual(await people(seriesId), staff)
    const cancel = await previewCancellation(options, { seriesId })
    assert.equal((await cancelSeries(options, { ...cancel.command, key: 'cancel' })).occurrences.length, 3)
  })

  await t.test('a service edit during common assignment aborts before creation and permits a retry', async t => {
    const { options, request, counts } = await delegatedSetup()
    const command = { ...request, sameAssignee: true }
    const writer = new Pool({ connectionString: url, max: 1, idleTimeoutMillis: 0 })
    t.after(() => writer.end())
    const { rows: [{ pid: waiter }] } = await writer.query('SELECT pg_backend_pid() AS pid')
    let pending
    try {
      await withPostgresTransaction(pool, async ({ client }) => {
        await client.query(`UPDATE reserve_core.catalog
          SET body=jsonb_set(body, '{duration}', '90')
          WHERE scope=$1 AND kind='services' AND ref='other'`, [options.scope])
        pending = createSeries({ ...options, pool: writer }, command)
        await waitForLock(client, pending, { waiter, operation: 'common assignment behind service edit' })
      })
      await assert.rejects(pending, { code: 'catalog_changed', status: 409 })
    } finally {
      await pending?.catch(() => {})
    }
    assert.deepEqual(await counts(), [0, 0, 0, 0, 0, 0])
    const created = await createSeries(options, command)
    assert.deepEqual(await createSeries(options, command), created)
    assert.deepEqual(await counts(), [3, 3, 3, 3, 3, 1])
    const first = await options.storage.claim(created.occurrences[0].receipt.id)
    assert.equal(first.lines[0].endTime, '2032-01-05T10:30:00.000Z')
  })

  await t.test('common assignee selection and creation share one locked owner read', async () => {
    const { options, request } = await delegatedSetup()
    let reads = 0
    const observed = afterQuery(sql => { if (sql.includes("c.body->>'actor'")) reads++ })
    const saved = await createSeries({ ...options, pool: observed, constraints: { maxActivePerOwner: 3 } },
      { ...request, sameAssignee: true })
    assert.equal(saved.occurrences.length, 3)
    assert.equal(reads, 1)
  })

  await t.test('parallel series select distinct specialists under the team locks', async () => {
    const { options, request, counts } = await delegatedSetup()
    const command = { ...request, sameAssignee: true }
    const results = await Promise.all(['one', 'two'].map(actor => createSeries({ ...options, actor }, command)))
    assert.deepEqual(results.map(row => row.assignee).sort(), ['staff0', 'staff1'])
    await assert.rejects(createSeries(options, command), { code: 'no_common_assignee' })
    assert.deepEqual(await counts(), [6, 6, 6, 6, 6, 2])
  })

  await t.test('a different offering cannot inspect revisions or replay an edit', async () => {
    const { options, request } = await delegatedSetup()
    const { seriesId } = await createSeries(options, request)
    const change = { seriesId, index: 0, revision: 1, bookingRevision: 1, key: 'exception', action: 'cancel' }
    await changeOccurrence(options, change)
    const other = { ...options, offering: undefined, definitions: undefined }
    await assert.rejects(changeOccurrence(other, change), { code: 'not_found', status: 404 })
    await assert.rejects(changeOccurrence(other, { ...change, key: 'new' }), { status: 404 })
    await assert.rejects(getSeries(other, { seriesId }), { status: 404 })
  })

  function afterQuery(hook) {
    return {
      async connect() {
        const client = await pool.connect()
        return {
          on: client.on.bind(client), removeListener: client.removeListener.bind(client),
          release: client.release.bind(client),
          async query(sql, values) {
            const result = await client.query(sql, values)
            await hook(sql)
            return result
          },
        }
      },
    }
  }

  await t.test('a whole series view reads the claims once and keeps original index order', async () => {
    const { ctx } = await setup()
    const { seriesId, occurrences } = await createSeries(ctx, input)
    let reads = 0
    const observed = afterQuery(sql => { if (sql.includes('FROM reserve_core.claims')) reads++ })
    const view = await getSeries({ ...ctx, pool: observed }, { seriesId })
    assert.equal(reads, 1)
    assert.deepEqual(view.occurrences.map(row => row.booking.id), occurrences.map(row => row.receipt.id))
  })

  for (const action of ['cancel', 'reschedule']) {
    await t.test(action + ' rechecks each revision under lock after a concurrent standalone confirmation', async () => {
      const { ctx, counts } = await setup()
      const { seriesId, occurrences } = await createSeries(ctx, input)
      const moving = action === 'reschedule'
      const preview = moving
        ? await previewSeriesMove(ctx, { seriesId, shift: { time: '11:00' } })
        : await previewCancellation(ctx, { seriesId })
      let confirmed = false
      const observed = afterQuery(async sql => {
        if (!confirmed && sql.includes('FROM reserve_core.claims')) {
          await bookingsFor(ctx).confirm({ id: occurrences[2].receipt.id, revision: 1, key: 'single' })
          confirmed = true
        }
      })
      const run = moving ? rescheduleSeries : cancelSeries
      await assert.rejects(run({ ...ctx, pool: observed }, { ...preview.command, key: 'batch' }),
        { code: 'stale_revision', occurrence: 2 })
      assert(confirmed)
      const view = await getSeries(ctx, { seriesId })
      assert.equal(view.revision, 1)
      assert.deepEqual(view.occurrences.map(row => row.booking.revision), [1, 1, 2])
      assert.deepEqual(await counts(), [3, 6, 4, 4, 4, 1])
    })
  }

  await t.test('a series append reads the new queue head after waiting for an acknowledgment', async t => {
    const { ctx } = await setup()
    const { seriesId, occurrences } = await createSeries(ctx, input)
    const { command } = await previewCancellation(ctx, { seriesId })
    const { id } = occurrences[1].receipt
    const writer = new Pool({ connectionString: url, max: 1, idleTimeoutMillis: 0 })
    t.after(() => writer.end())
    const { rows: [{ pid: waiter }] } = await writer.query('SELECT pg_backend_pid() AS pid')
    let pending
    try {
      await withPostgresTransaction(pool, async host => {
        await host.storage(ctx.scope).transaction(async tx => {
          await tx.lockKey('outbox', JSON.stringify(['calendar', id]))
          const head = await tx.queueHead('calendar', id)
          await tx.setDelivery(JSON.stringify([ctx.scope, head.eventId, 'calendar']),
            { status: 'delivered', deliveredAt: clock() })
        })
        pending = cancelSeries({ ...ctx, pool: writer }, { ...command, key: 'cancel' })
        await waitForLock(host.client, pending, { waiter, operation: 'series append', advisory: true })
      })
      await pending
    } finally {
      await pending?.catch(() => {})
    }
    await ctx.storage.transaction(async tx => {
      const head = await tx.queueHead('calendar', id)
      assert.equal(head.revision, 2)
      assert.equal(head.dueAt, clock())
      assert.equal((await tx.outboxStats('calendar', clock())).blocked, 2)
    })
  })

  await t.test('an inconsistent queue rolls back every visit and identifies the original index', async () => {
    const { ctx, counts } = await setup()
    const { seriesId, occurrences } = await createSeries(ctx, {
      ...input, rule: { ...rule, exclude: ['2032-01-06'] },
    })
    const { command } = await previewCancellation(ctx, { seriesId })
    const before = await counts()
    await ctx.storage.transaction(async tx => {
      const head = await tx.queueHead('calendar', occurrences[1].receipt.id)
      await tx.setDelivery(JSON.stringify([ctx.scope, head.eventId, 'calendar']),
        { status: 'queued', job: { ...head, dueAt: null } })
    })
    await assert.rejects(cancelSeries(ctx, { ...command, key: 'cancel' }),
      { code: 'inconsistent_outbox', status: 503, occurrence: 2 })
    assert.deepEqual(await counts(), before)
    const view = await getSeries(ctx, { seriesId })
    assert.equal(view.revision, 1)
    assert.ok(view.occurrences.every(row => row.booking.revision === 1))
  })

  await t.test('batched receipts replay through the engine and two consumers drain in revision order', async () => {
    const { ctx, counts } = await setup()
    const options = { ...ctx, outbox: ['calendar', 'mail'] }
    const { seriesId, occurrences } = await createSeries(options, input)
    const move = await previewSeriesMove(options, { seriesId, shift: { time: '11:00' } })
    await rescheduleSeries(options, { ...move.command, key: 'move' })
    const cancel = await previewCancellation(options, { seriesId })
    await cancelSeries(options, { ...cancel.command, key: 'cancel' })
    const replay = await bookingsFor(options).create({ key: 'series-' + seriesId + '-0', plan: input.plan })
    assert.deepEqual(replay, occurrences[0].receipt)
    assert.deepEqual(await counts(), [3, 0, 9, 9, 18, 1])
    const delivered = []
    const worker = createReserve({ clock, storage: () => ctx.storage, plugins: [{
      name: 'notifications', consumers: options.outbox.map(name => ({
        name, deliver(event) { delivered.push({ name, ...event }) },
      })),
    }] })
    for (const expected of [6, 6, 6, 0]) {
      assert.deepEqual(await worker.outbox.drainOutbox({ scope: ctx.scope }), { delivered: expected, skipped: 0, failures: [] })
    }
    for (const name of options.outbox) {
      for (const { receipt } of occurrences) {
        const history = delivered.filter(row => row.name === name && row.id === receipt.id)
        assert.deepEqual(history.map(row => row.revision), [1, 2, 3])
        assert.deepEqual(history.map(row => row.action), ['create', 'reschedule', 'cancel'])
      }
    }
  })

  await t.test('series without outbox consumers still persist all commands and events', async () => {
    const { ctx, counts } = await setup()
    const options = { ...ctx, outbox: undefined }
    const { seriesId } = await createSeries(options, input)
    const { command } = await previewCancellation(options, { seriesId })
    await cancelSeries(options, { ...command, key: 'cancel' })
    assert.deepEqual(await counts(), [3, 0, 6, 6, 0, 1])
  })

  await t.test('Fetch preview keeps one snapshot across a concurrent checkout', async () => {
    const { ctx, single } = await setup()
    let committed = false, reads = 0
    const observedPool = afterQuery(async sql => {
      if (sql.includes("c.body->>'actor'")) reads++
      if (!committed && sql.includes('FROM reserve_core.allocations')) {
        await single()
        committed = true
      }
    })
    const handle = createSeriesHandler({ resolveContext: () =>
      ({ ...ctx, pool: observedPool, constraints: { maxActivePerOwner: 100 } }) })
    const sdk = createSeriesClient({ baseURL: 'https://clinic.test/api',
      fetch: (url, init) => handle(new Request(url, init)) })
    const preview = { rule: { ...rule, count: 100 }, plan: input.plan }
    assert.equal((await sdk.preview(preview)).available, true)
    assert.equal(committed, true)
    assert.equal(reads, 1)
    assert.equal((await sdk.preview(preview)).available, false)
    assert.equal(reads, 2)
  })

  await t.test('SDK and Fetch handler exercise all eight operations against PostgreSQL', async () => {
    const { ctx, counts } = await setup()
    const seen = new Map()
    function connect(context) {
      const handle = createSeriesHandler({ resolveContext: () => context })
      return createSeriesClient({ baseURL: 'https://clinic.test/api', async fetch(url, init) {
        const response = await handle(new Request(url, init))
        if (response.ok) seen.set(new URL(url).pathname.slice(4), response.status)
        return response
      } })
    }
    const sdk = connect(ctx)
    assert.equal((await sdk.preview({ rule, plan: input.plan })).available, true)
    assert.deepEqual(await counts(), [0, 0, 0, 0, 0, 0])
    const created = await sdk.create(input)
    const { seriesId } = created
    assert.deepEqual(await sdk.create(input), created)
    const other = connect({ ...ctx, actor: 'someone-else' })
    await assert.rejects(other.get({ seriesId }), { status: 404, code: 'not_found' })
    await assert.rejects(connect((await setup()).ctx).get({ seriesId }), { status: 404 })
    const { revision, occurrences } = await sdk.get({ seriesId })
    assert.equal(occurrences.length, 3)
    const change = { seriesId, revision, index: 0, bookingRevision: occurrences[0].booking.revision,
      action: 'reschedule', startTime: '2032-01-05T12:00Z', key: 'exception' }
    await sdk.changeOccurrence(change)
    await assert.rejects(sdk.changeOccurrence({ ...change, key: 'stale' }), { status: 409, code: 'stale_revision' })
    const move = await sdk.previewMove({ seriesId, shift: { time: '10:00' } })
    assert.deepEqual(move.skipped, [{ index: 0, reason: 'exception' }])
    const moved = await sdk.reschedule({ ...move.command, key: 'move' })
    assert.equal(moved.occurrences.length, 2)
    const cancel = await sdk.previewCancellation({ seriesId })
    await sdk.cancel({ ...cancel.command, key: 'cancel' })
    const final = await sdk.get({ seriesId })
    assert.deepEqual(final.occurrences.map(row => row.booking.status), ['pending', 'cancelled', 'cancelled'])
    assert.equal(final.revision, 4)
    assert.deepEqual(seen, new Map(seriesOperations.map(route => [route.path, route.success])))
  })

  await t.test('series SDK preserves conflict index and exposes no partial booking', async () => {
    const { ctx, single, counts } = await setup()
    const handle = createSeriesHandler({ resolveContext: () => ctx })
    const sdk = createSeriesClient({ baseURL: 'https://clinic.test/api',
      fetch: (url, init) => handle(new Request(url, init)) })
    await single()
    const before = await counts()
    const gap = { rule: { ...rule, first: '2032-03-26', time: '02:30',
      timeZone: 'Europe/Warsaw', exclude: ['2032-03-27'] }, plan: input.plan }
    for (const call of [() => sdk.preview(gap), () => sdk.create({ ...gap, key: 'gap' })]) {
      await assert.rejects(call, { status: 400, code: 'invalid_rule', occurrence: 2 })
    }
    assert.deepEqual(await counts(), before)
    await assert.rejects(sdk.create(input), error =>
      error instanceof ReserveApiError && error.status === 409 && error.code === 'slot_taken' && error.occurrence === 2)
    await assert.rejects(sdk.create({ ...input, rule: { ...rule, count: 101 } }),
      { status: 400, code: 'invalid_rule' })
    assert.deepEqual(await counts(), before)
  })
})
