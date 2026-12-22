import test from 'node:test'
import assert from 'node:assert/strict'
import { memoryStorage } from '@akariworks/reserve-testing'
import { proposals } from '../recurrence/proposals.js'
import { createReservationEngine } from '@akariworks/reserve/adapter'
import { moveOperation, normalizeShift } from '../recurrence/recurrence-move.js'
import { prepareSeriesRequest } from '@akariworks/reserve/series-support'
import { catalog, clock, stage, visits } from './fixtures.js'

test('proposal occupancy matches the former memory store at exact buffer and expiry boundaries', async () => {
  const store = memoryStorage({ resources: [], services: [] })
  const overlay = proposals()
  for (const [id, expiresAt] of [['a', 100], ['b', null]]) {
    const claim = { id, revision: 1, actor: 'owner', status: 'pending', expiresAt, lines: [
      { resource: 'room', blockedStart: 10, blockedEnd: 30, units: 2, service: 'consultation', guestCount: 2 },
      { resource: id, blockedStart: 15, blockedEnd: 25, units: 1 },
    ] }
    overlay.add(claim)
    await store.transaction(tx => tx.save(claim))
  }
  const cached = Object.freeze([{ resource: 'other', blockedStart: 10, blockedEnd: 20, units: 1 }])
  const merged = overlay.merge(cached, ['room', 'room'], 0, 40, 99)
  assert.equal(merged.length, 3)
  assert.equal(merged[0], cached[0])
  const sort = rows => rows.sort((a, b) => a.resource.localeCompare(b.resource))
  for (const ids of [['a'], ['b'], ['room'], ['room', 'a', 'b'], ['room', 'room'], ['other']]) {
    for (const now of [99, 100, 101]) {
      for (const [from, to] of [[0, 10], [0, 11], [12, 15], [25, 30], [30, 40], [0, 40]]) {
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
  const settings = prepareSeriesRequest({ ...options, policies: { transition: [{ code: 'keep_first', allows: ({ claim }) => claim.id !== moves[0].id }] } }).options()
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

test('series move forwards optional batch appends and excludes worker and admin methods', async () => {
  const session = Object.freeze({
    async appendDeliveries(id, queues, build) {
      assert.equal(this, session)
      assert.equal(id, 'booking')
      assert.equal(build(queues[0].consumer), 'mail')
    },
    get deliveryWithEvent() { assert.fail('worker method accessed') },
  })
  for (const tx of [{}, session]) {
    const store = { transaction: run => run(tx) }
    const check = async writer => {
      for (const key of ['deliveryWithEvent', 'delivery', 'dueDeliveries', 'deadLetters', 'outboxStats',
        'event', 'insertCatalog', 'updateCatalog', 'replaceSchedules']) {
        assert.equal(key in writer, false, key)
      }
      if (tx !== session) return assert.equal(writer.appendDeliveries, undefined)
      await writer.appendDeliveries('booking', [{ consumer: 'mail' }], name => name)
    }
    const ctx = { api: scoped => ({ bookings: { reschedule: () => scoped.transaction(check) } }) }
    await moveOperation(ctx, { store }, [])({})
  }
})

test('series moves validate local time and fold before planning', () => {
  for (const time of ['00:00', '23:59'])
    assert.deepEqual(normalizeShift({ time }), { days: 0, time, fold: 'earlier' })
  for (const [field, value] of [['time', '24:00'], ['time', '9:00'], ['fold', 'both']])
    assert.throws(() => normalizeShift({ time: '09:00', [field]: value }), { code: 'invalid_' + field })
})
