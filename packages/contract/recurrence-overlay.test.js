import test from 'node:test'
import assert from 'node:assert/strict'
import { memoryStorage } from '@akariworks/reserve-testing'
import { proposals } from '../recurrence/proposals.js'
import { createReservationEngine } from '@akariworks/reserve'
import { previewSeries } from '@akariworks/reserve-recurrence'
import { moveOperation, normalizeShift } from '../recurrence/recurrence-move.js'
import { prepareSeriesRequest } from '@akariworks/reserve/series-support'
import { catalog, clock, stage, visits } from './fixtures.js'

test('proposal occupancy matches the former memory store at exact buffer and expiry boundaries', async () => {
  const store = memoryStorage({ resources: [], services: [] })
  const overlay = proposals()
  for (const [id, expiresAt] of [['a', 100], ['b', null]]) {
    const claim = { id, revision: 1, actor: 'owner', status: 'pending', expiresAt, lines: [
      { resource: 'room', blockedStart: 10, blockedEnd: 30, units: 2 },
      { resource: id, blockedStart: 15, blockedEnd: 25, units: 1 },
    ] }
    overlay.add(claim)
    await store.transaction(tx => tx.save(claim))
  }
  const cached = Object.freeze([{ resource: 'other', blockedStart: 10, blockedEnd: 20, units: 1 }])
  const merged = overlay.merge(cached, ['room', 'room'], 0, 40, 99)
  assert.equal(merged.length, 3)
  assert.equal(merged[0], cached[0])
  assert.equal(cached.length, 1)
  for (const ids of [['a'], ['b'], ['room'], ['room', 'a', 'b'], ['room', 'room'], ['other']]) {
    for (const now of [99, 100, 101]) {
      for (const [from, to] of [[0, 10], [0, 11], [12, 15], [25, 30], [30, 40], [0, 40]]) {
        const sort = rows => rows.sort((a, b) => a.resource.localeCompare(b.resource))
        assert.deepEqual(sort(overlay.merge([], ids, from, to, now)), sort(await store.busy(ids, from, to, now)))
      }
    }
  }
})

test('move previews use only reads and stage allocations only after policy approval', async () => {
  const store = memoryStorage(catalog())
  const options = { clock, actor: 'owner' }
  const { bookings } = createReservationEngine({ ...options, storage: store })
  const at = hour => '2032-01-05T' + hour + ':00:00Z'
  const moves = []
  for (const hour of ['09', '10', '11']) {
    const plan = visits([{ ...stage, startTime: at(hour) }])
    const { id, revision } = await bookings.create({ key: hour, plan })
    moves.push({ id, revision, startTime: at('14') })
  }
  const before = store.inspect()
  const journal = { busy: store.busy, store: { ...store, transaction: () => assert.fail('write') } }
  const events = []
  const settings = prepareSeriesRequest({ ...options, transitionPolicies: [({ claim }) => claim.id !== moves[0].id] }).options()
  const preview = moveOperation({ observe: event => events.push(event.operation) }, journal, moves, settings)
  await assert.rejects(preview(moves[0]), { code: 'transition_denied' })
  assert.deepEqual(await preview(moves[1]), { status: 'pending', expiresAt: null })
  await assert.rejects(preview(moves[2]), { code: 'slot_taken' })
  assert.deepEqual(events, Array(3).fill('bookings.previewReschedule'))
  assert.deepEqual(store.inspect(), before)
})

test('series moves preserve the transaction receiver and inherited methods', async () => {
  const store = memoryStorage(catalog())
  const ctx = prepareSeriesRequest({ clock, actor: 'owner', scope: 'series' })
  const { bookings } = ctx.api(store)
  const { id, revision } = await bookings.create({ key: 'first', plan: visits([stage]) })
  const input = { id, revision, startTime: '2032-01-05T14:00:00Z' }
  class Session {
    #tx
    constructor(tx) {
      this.#tx = tx
      const { lockCommand, ...rest } = tx
      Object.assign(this, rest)
      Object.freeze(this)
    }
    lockCommand(...args) { return this.#tx.lockCommand(...args) }
  }
  const journal = {
    store: { ...store, transaction: work => store.transaction(tx => work(new Session(tx))) },
    busy: async () => [],
  }
  const result = await moveOperation(ctx, journal, [input])(input)
  assert.equal(result.revision, revision + 1)
  assert.equal((await bookings.get({ id })).plan.steps[0].startTime, new Date(input.startTime).toISOString())
})

test('series move delegates optional delivery reads only when available on the session', async () => {
  for (const supported of [false, true]) {
    const store = memoryStorage(catalog())
    const session = Object.freeze({
      ...(supported && {
        async deliveryWithEvent(key, eventId) {
          assert.equal(this, session)
          assert.deepEqual([key, eventId], ['delivery', 'event'])
          return { state: undefined, event: undefined }
        },
      }),
    })
    const journal = { store: { ...store, transaction: run => run(session) } }
    const ctx = {
      api: storage => ({ bookings: { reschedule: () => storage.transaction(async tx => {
        if (!supported) return assert.equal(tx.deliveryWithEvent, undefined)
        assert.deepEqual(await tx.deliveryWithEvent('delivery', 'event'), { state: undefined, event: undefined })
      }) } }),
    }
    await moveOperation(ctx, journal, [{ id: 'one' }])({ id: 'one' })
  }
})

test('series rules and moves share time and fold validation with distinct errors', () => {
  const rule = { first: '2032-01-05', timeZone: 'UTC', frequency: 'daily', count: 1 }
  for (const time of ['00:00', '23:59']) {
    assert.equal(previewSeries({ ...rule, time })[0].startTime, rule.first + 'T' + time + ':00.000Z')
    assert.deepEqual(normalizeShift({ time }), { days: 0, time, fold: 'earlier' })
  }
  for (const [field, value] of [['time', '24:00'], ['time', '9:00'], ['fold', 'both']]) {
    const shift = { time: '09:00', [field]: value }
    assert.throws(() => previewSeries({ ...rule, ...shift }), { name: 'RangeError', message: field })
    assert.throws(() => normalizeShift(shift), { code: 'invalid_' + field })
  }
})
