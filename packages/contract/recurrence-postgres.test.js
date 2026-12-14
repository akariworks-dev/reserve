import { createAdmin } from '@akariworks/reserve/admin'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { Pool } from 'pg'
import { createReserve, requireCalendar } from '@akariworks/reserve'
import { createPostgresStorage, installPostgres } from '@akariworks/reserve-postgres'
import { catalog, clock, stage, visits } from './fixtures.js'
import { previewAvailability } from './recurrence-availability.js'
import { changeOccurrence, createSeries, getSeries, installSeries } from './recurrence-postgres.js'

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
  await installPostgres(pool)
  await installSeries(pool)
  async function setup() {
    const scope = randomUUID()
    const storage = createPostgresStorage(pool, { scope })
    await createAdmin(storage).catalog.apply(catalog())
    const ctx = { pool, scope, storage, clock, actor: 'owner', outbox: ['calendar'] }
    const api = createReserve({ storage: () => storage, clock, outbox: ctx.outbox })
      .forRequest({ scope, principal: 'other' })
    const single = () => api.bookings.create({ key: 'single', plan: visits([{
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
    const request = { ...input, rule: { ...rule, exclude: ['2032-01-06'] } }
    const [a, b] = await Promise.all([createSeries(ctx, request), createSeries(ctx, request)])
    assert.deepEqual(a, b)
    assert.deepEqual(a.occurrences.map(row => row.index), [0, 2])
    for (const row of a.occurrences) {
      const claim = await ctx.storage.claim(row.receipt.id)
      assert.equal(claim.lines[0].startTime, row.startTime)
    }
    assert.deepEqual(await createSeries(ctx, { ...request, rule: { ...request.rule, interval: 1 } }), a)
    await assert.rejects(createSeries(ctx, input), { code: 'key_reused' })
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

  await t.test('owner quota and missing provider coverage abort all writes', async () => {
    const { ctx, counts } = await setup()
    await assert.rejects(createSeries({ ...ctx, rules: { maxActivePerOwner: 2 } }, input),
      { code: 'owner_limit', occurrence: 2 })
    const source = { code: 'calendar', version: 'v1', maxAgeMs: 1000, asOf: clock(), intervals: [],
      coverage: { from: Date.parse(rule.first), to: Date.parse('2032-01-07') } }
    await assert.rejects(createSeries({ ...ctx, plugins: [requireCalendar(source)], providers: [source] }, input),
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
    const api = createReserve({ storage: () => ctx.storage, clock, outbox: ctx.outbox })
      .forRequest({ scope: ctx.scope, principal: ctx.actor })
    await api.bookings.cancel({ id, revision, key: 'cancel' })
    const before = await counts()
    assert.deepEqual(await createSeries(ctx, input), original)
    assert.equal((await ctx.storage.claim(id)).status, 'cancelled')
    assert.deepEqual(await counts(), before)
  })

  await t.test('100 visits across Warsaw DST keep local time and create one event per visit', async () => {
    const { ctx, counts } = await setup()
    const timeZone = 'Europe/Warsaw'
    const result = await createSeries({ ...ctx, timezone: timeZone }, {
      ...input, rule: { ...rule, timeZone, count: 100 },
    })
    assert.equal(result.occurrences.length, 100)
    assert.equal(result.occurrences[0].startTime, '2032-01-05T08:00:00.000Z')
    assert.equal(result.occurrences[99].startTime, '2032-04-13T07:00:00.000Z')
    assert.equal(new Set(result.occurrences.map(row => row.receipt.id)).size, 100)
    assert.deepEqual(await counts(), [100, 200, 100, 100, 100, 1])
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
    const api = createReserve({ storage: () => ctx.storage, clock, outbox: ctx.outbox })
      .forRequest({ scope: ctx.scope, principal: ctx.actor })
    await api.bookings.reschedule({ key: 'single', id: occurrences[0].receipt.id,
      revision: 1, startTime: '2032-01-05T11:00Z' })
    await assert.rejects(changeOccurrence(ctx, { seriesId, index: 0, key: 'cancel',
      action: 'cancel', revision: 1, bookingRevision: 1 }), { code: 'stale_revision' })
    const current = await getSeries(ctx, { seriesId })
    assert.equal(current.revision, 1)
    assert.equal(current.occurrences[0].booking.revision, 2)
  })
})
