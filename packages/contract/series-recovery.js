import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createAdmin } from '@akariworks/reserve/admin'
import { createReserve } from '@akariworks/reserve'
import { createPostgresStorage } from '@akariworks/reserve-postgres'
import {
  cancelSeries, changeOccurrence, createSeries, getSeries, installSeries,
  previewCancellation, previewSeriesMove, rescheduleSeries,
} from '@akariworks/reserve-recurrence'
import { catalog, clock, stage, visits } from './fixtures.ts'

export async function prepareSeries(source, coreSnapshot) {
  await installSeries(source)
  const scope = randomUUID()
  const actor = 'customer'
  const context = pool => ({ pool, scope, actor, clock, outbox: ['mail'] })
  const ctx = context(source)
  const queue = { scope, consumer: 'mail' }
  const received = []
  let now = clock()
  const unavailable = Error('mail temporarily unavailable')
  let retryId
  function worker(pool, failClaim) {
    return createReserve({
      storage: scope => createPostgresStorage(pool, { scope }),
      clock: () => now,
      delivery: { retryMs: 1000, jitter: 0 },
      plugins: [{ name: 'notifications', consumers: [{
        name: 'mail',
        deliver(event) {
          if (event.id === failClaim) {
            retryId = event.eventId
            throw unavailable
          }
          received.push(event)
        },
      }] }],
    })
  }
  async function snapshot(pool) {
    const core = await coreSnapshot(pool, scope)
    const creations = await pool.query('SELECT * FROM reserve_series.creations WHERE scope=$1', [scope])
    const changes = await pool.query('SELECT * FROM reserve_series.changes WHERE scope=$1 ORDER BY revision', [scope])
    return { core, creations: creations.rows, changes: changes.rows }
  }

  await createAdmin(createPostgresStorage(source, { scope })).catalog.apply(catalog())
  const create = {
    key: 'series', plan: visits([stage]),
    rule: { first: '2032-01-05', time: '09:00', timeZone: 'UTC', frequency: 'daily', count: 6,
      exclude: ['2032-01-06'] },
  }
  const created = await createSeries(ctx, create)
  const { seriesId } = created
  const lastId = created.occurrences.at(-1).receipt.id
  const exception = { seriesId, index: 2, key: 'individual', revision: 1, bookingRevision: 1,
    action: 'reschedule', startTime: '2032-01-07T12:00Z' }
  const changed = await changeOccurrence(ctx, exception)
  const remove = { seriesId, index: 3, key: 'remove', revision: 2, bookingRevision: 1, action: 'cancel' }
  const removed = await changeOccurrence(ctx, remove)
  const preview = await previewSeriesMove(ctx, { seriesId, shift: { time: '11:00' } })
  assert.equal(preview.available, true)
  const move = { ...preview.command, key: 'move' }
  const moved = await rescheduleSeries(ctx, move)
  assert.deepEqual(moved.occurrences.map(row => row.index), [0, 4, 5])
  const suffix = await previewCancellation(ctx, { seriesId, fromIndex: 5 })
  const cancel = { ...suffix.command, key: 'suffix' }
  const cancelled = await cancelSeries(ctx, cancel)
  const view = await getSeries(ctx, { seriesId })
  assert.equal(view.revision, 5)
  assert.deepEqual(view.occurrences.map(row => row.index), [0, 2, 3, 4, 5])
  const remaining = await previewCancellation(ctx, { seriesId })
  assert.deepEqual(remaining.command.targets.map(row => row.index), [0, 4])

  // Four creates are acknowledged. The last visit's move and cancellation
  // must wait for its failed creation event, even after restore.
  const original = worker(source, lastId)
  const first = await original.outbox.drainOutbox({ scope })
  assert.equal(first.delivered, 4)
  assert.equal(first.failures.length, 1)
  assert.equal(first.failures[0].error, unavailable)
  const health = await original.outbox.inspectOutbox(queue)
  assert.deepEqual([health.pending, health.due, health.retrying, health.blocked], [7, 4, 1, 2])
  const before = await snapshot(source)
  assert.equal(before.creations.length, 1)
  assert.deepEqual(before.changes.map(row => row.revision), [2, 3, 4, 5])

  return async destination => {
    const restored = context(destination)
    const reserve = worker(destination)
    assert.deepEqual(await snapshot(destination), before)
    assert.deepEqual(await getSeries(restored, { seriesId }), view)
    assert.deepEqual(await previewCancellation(restored, { seriesId }), remaining)
    assert.deepEqual(await reserve.outbox.inspectOutbox(queue), health)
    assert.deepEqual(await createSeries(restored, create), created)
    assert.deepEqual(await changeOccurrence(restored, exception), changed)
    assert.deepEqual(await changeOccurrence(restored, remove), removed)
    assert.deepEqual(await rescheduleSeries(restored, move), moved)
    assert.deepEqual(await cancelSeries(restored, cancel), cancelled)
    await assert.rejects(changeOccurrence(restored, { ...exception, startTime: '2032-01-07T13:00Z' }),
      { code: 'key_reused' })
    await assert.rejects(cancelSeries(restored, { ...cancel, key: 'stale' }), { code: 'stale_revision' })
    await assert.rejects(getSeries({ ...restored, actor: 'other' }, { seriesId }), { code: 'not_found' })
    const { bookings, availability } = reserve.forRequest({ scope, principal: 'other' })
    const check = startTime => availability.evaluate({ plan: visits([{ ...stage, startTime }]) })
    // Original slots, the excluded day and both cancelled dates must be free.
    for (const startTime of [stage.startTime, '2032-01-06T09:00Z', '2032-01-07T09:00Z',
      '2032-01-08T09:00Z', '2032-01-10T11:00Z']) {
      assert.deepEqual(await check(startTime), { available: true })
    }
    for (const startTime of ['2032-01-05T11:00Z', exception.startTime]) {
      await assert.rejects(bookings.create({ key: 'competing', plan: visits([{ ...stage, startTime }]) }),
        { code: 'slot_taken' })
    }
    assert.deepEqual(await snapshot(destination), before)

    // Append to the restored queues before processing their older revisions.
    const next = await cancelSeries(restored, { ...remaining.command, key: 'remaining' })
    assert.equal(next.revision, 6)
    assert.deepEqual(next.occurrences.map(row => row.index), [0, 4])
    const final = await getSeries(restored, { seriesId })
    assert.deepEqual(final.occurrences[1], view.occurrences[1])
    assert.deepEqual(await check('2032-01-05T11:00Z'), { available: true })
    assert.deepEqual(await check(exception.startTime), { available: false, reason: 'slot_taken' })
    async function drain(delivered) {
      assert.deepEqual(await reserve.outbox.drainOutbox({ scope }), { delivered, skipped: 0, failures: [] })
    }
    await drain(4)
    await drain(2)
    now += 999
    await drain(0)
    assert.equal(received.some(event => event.id === lastId), false)
    now++
    await drain(1)
    assert.equal(received.at(-1).eventId, retryId)
    await drain(1)
    await drain(1)
    await drain(0)
    assert.equal((await reserve.outbox.inspectOutbox(queue)).pending, 0)
    const after = await snapshot(destination)
    assert.equal(after.core.events.length, 13)
    assert.equal(after.core.deliveries.length, 13)
    assert.deepEqual(after.changes.map(row => row.revision), [2, 3, 4, 5, 6])
    assert.equal(new Set(received.map(event => event.eventId)).size, 13)
    assert.deepEqual(received.map(event => event.eventId).sort(), after.core.events.map(row => row.event_id).sort())
    for (const { booking } of final.occurrences) {
      assert.deepEqual(received.filter(event => event.id === booking.id).map(event => event.revision),
        Array.from({ length: booking.revision }, (_, i) => i + 1))
    }
    assert.deepEqual(await snapshot(source), before)
  }
}
