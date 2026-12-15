import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { Pool } from 'pg'
import { createAdmin } from '@akariworks/reserve/admin'
import { createReserve, requireCalendar } from '@akariworks/reserve'
import { createPostgresStorage } from '@akariworks/reserve-postgres'
import { changeOccurrence, createSeries, installSeries } from '@akariworks/reserve-recurrence'
import { createWaitlist, installWaitlist } from '../waitlist/index.js'
import { catalog, clock, stage, visits } from './fixtures.js'
import { installTestPostgres } from './postgres-setup.js'

const plan = visits([stage])
const change = ({ entryId, revision }, key = 'finish') => ({ entryId, revision, key })
const url = process.env.RESERVE_TEST_PG

test('waitlist rejects invalid inputs before acquiring a connection', async () => {
  const queue = createWaitlist({ scope: 'clinic' })
  assert.throws(() => queue.forOwner(''), { code: 'invalid_input' })
  assert.throws(() => queue.forOwner('a', 1.5), { code: 'invalid_input' })
  const a = queue.forOwner('a')
  await assert.rejects(a.join({ plan, key: 'join', priority: 3 }), { code: 'unknown_field' })
  await assert.rejects(a.join({ plan: { steps: [] }, key: 'join' }), { code: 'invalid_input' })
  await assert.rejects(a.accept({ entryId: 'x', revision: 0, key: 'x' }), { code: 'invalid_input' })
  await assert.rejects(queue.expire({ key: 'x', limit: 101 }), { code: 'invalid_input' })
})

test('waitlist transactions', { skip: !url && 'set RESERVE_TEST_PG' }, async t => {
  const target = new URL(url)
  assert.equal(target.hostname, '127.0.0.1')
  assert.equal(target.pathname, '/reserve_contract')
  assert.equal(target.search, '')
  const pool = new Pool({ connectionString: url, max: 8 })
  t.after(() => pool.end())
  await installTestPostgres(pool)
  await installWaitlist(pool)
  await installWaitlist(pool)

  async function setup(capacity = 1) {
    const scope = randomUUID()
    const storage = createPostgresStorage(pool, { scope })
    const data = catalog()
    for (const resource of data.resources) resource.quantity = capacity
    await createAdmin(storage).catalog.apply(data)
    let time = clock()
    const reserve = { clock: () => time, rules: { holdMs: 300000 }, outbox: ['mail'] }
    const queue = createWaitlist({ scope, pool, reserve })
    const api = owner => createReserve({ ...reserve, storage: () => storage }).forRequest({ scope, principal: owner })
    const match = key => queue.match({ plan, key })
    const events = async () => (await pool.query(
      'SELECT status FROM reserve_waitlist.outbox WHERE scope=$1 ORDER BY revision', [scope])).rows.map(r => r.status)
    return { scope, queue, api, match, events, set: value => { time = value },
      a: queue.forOwner('a'), b: queue.forOwner('b') }
  }

  await t.test('priority, scope, command identity and replay after conversion', async () => {
    const { queue, a, b, match, api, scope, set } = await setup()
    const request = { key: 'join', plan }
    const [first, retry] = await Promise.all([a.join(request), a.join(request)])
    assert.deepEqual(first, retry)
    await assert.rejects(a.join({ ...request, plan: visits([{ ...stage, service: 'other' }]) }), { code: 'key_reused' })
    const second = await queue.forOwner('b', 5).join(request)
    await assert.rejects(a.get(second.entryId), { code: 'not_found' })
    await assert.rejects(createWaitlist({ pool, scope: scope + 'x' }).forOwner('b').get(second.entryId), { code: 'not_found' })
    const [offer, same] = await Promise.all([match('open'), match('open')])
    assert.deepEqual(offer, same)
    assert.equal(offer.entryId, second.entryId)
    assert.equal(offer.expiresAt, clock() + 300000)
    assert.equal(offer.hold, undefined)
    await assert.rejects(a.accept(change(offer)), { code: 'not_found' })
    await assert.rejects(b.accept(change(second)), { code: 'stale_revision' })
    const result = await b.accept(change(offer))
    assert.equal(result.booking.status, 'pending')
    assert.equal((await api('b').bookings.get({ id: result.booking.id })).status, 'pending')
    set(offer.expiresAt + 1)
    assert.deepEqual(await b.accept(change(offer)), result)
    await assert.rejects(b.decline(change(offer)), { code: 'key_reused' })
    assert.deepEqual(await queue.expire({ key: 'tick' }), [])
    assert.deepEqual(await a.get(first.entryId), first)
  })

  await t.test('two workers, one place, expiry at equality and FIFO', async () => {
    const { a, b, queue, match, set } = await setup()
    const first = await a.join({ key: 'a', plan })
    set(clock() + 1)
    const second = await b.join({ key: 'b', plan })
    const offers = (await Promise.all([match('one'), match('two')])).filter(Boolean)
    assert.equal(offers.length, 1)
    assert.equal(offers[0].entryId, first.entryId)
    set(offers[0].expiresAt)
    await assert.rejects(a.accept(change(offers[0])), { code: 'offer_expired' })
    const expired = await queue.expire({ key: 'tick' })
    assert.equal(expired[0].status, 'expired')
    assert.deepEqual(await queue.expire({ key: 'tick' }), expired)
    assert.equal((await match('three')).entryId, second.entryId)
  })

  await t.test('poll expires a hold, promotes the next owner and closes missed visits', async () => {
    const { a, b, queue, set } = await setup()
    const first = await a.join({ key: 'first', plan })
    set(clock() + 10)
    const second = await b.join({ key: 'second', plan })
    const { offers: [offer] } = await queue.poll()
    assert.equal(offer.entryId, first.entryId)
    set(offer.expiresAt)
    const page = await queue.poll()
    assert.deepEqual(page.errors, [])
    assert.equal(page.expired[0].entryId, first.entryId)
    assert.equal(page.offers[0].entryId, second.entryId)
    const last = await a.join({ key: 'last', plan })
    set(Date.parse(stage.startTime))
    assert.equal((await queue.poll()).expired.length, 2)
    assert.equal((await a.get(last.entryId)).status, 'expired')
    await assert.rejects(a.join({ key: 'late', plan }), { code: 'visit_started' })
  })

  await t.test('poll advances past unavailable plans and orders independent pages', async () => {
    const { queue, a, api } = await setup()
    await api('x').bookings.create({ key: 'full', plan })
    await a.join({ key: 'one', plan })
    const later = visits([{ ...stage, startTime: '2032-01-05T11:00Z' }])
    const other = await a.join({ key: 'two', plan: later })
    const first = await queue.poll({ limit: 1 })
    assert.ok(first.after)
    const second = await queue.poll({ after: first.after, limit: 1 })
    assert.deepEqual([...first.offers, ...second.offers].map(row => row.entryId), [other.entryId])
    assert.equal((await queue.poll({ after: second.after, limit: 1 })).after, null)
  })

  await t.test('poll isolates calendar failures and rechecks snapshots on the next pass', async () => {
    const { scope } = await setup()
    const source = { code: 'calendar', version: 'v1', maxAgeMs: 1000, asOf: clock(),
      intervals: [], coverage: 'complete' }
    let missing = true
    const worker = createWaitlist({ pool, scope, reserve: { clock, plugins: [requireCalendar(source)] },
      context: owner => ({ providers: owner === 'a' && missing ? [] : [source] }) })
    const first = await worker.forOwner('a').join({ key: 'a', plan })
    const second = await worker.forOwner('b').join({ key: 'b',
      plan: visits([{ ...stage, startTime: '2032-01-05T13:00Z' }]) })
    const page = await worker.poll()
    assert.deepEqual(page.errors.map(e => e.code), ['calendar_unavailable'])
    assert.deepEqual(page.offers.map(o => o.entryId), [second.entryId])
    missing = false
    assert.deepEqual((await worker.poll()).offers.map(o => o.entryId), [first.entryId])
  })

  await t.test('a waiting owner can withdraw before a match', async () => {
    const { a, match } = await setup()
    const entry = await a.join({ key: 'join', plan })
    assert.equal((await a.leave(change(entry))).status, 'withdrawn')
    assert.equal(await match('empty'), null)
  })

  await t.test('independent accept keys race for one conversion', async () => {
    const { a, match, events } = await setup()
    await a.join({ key: 'join', plan })
    const offer = await match('one')
    const results = await Promise.allSettled(['x','y'].map(key => a.accept(change(offer, key))))
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1)
    assert.equal(results.find(r => r.status === 'rejected').reason.code, 'stale_revision')
    assert.deepEqual(await events(), ['waiting', 'offered', 'accepted'])
  })

  await t.test('capacity two, decline and withdrawal release their holds', async () => {
    const { a, b, match, api } = await setup(2)
    const first = await a.join({ key: 'join', plan })
    const second = await b.join({ key: 'join', plan })
    const offers = await Promise.all([match('x'), match('y')])
    assert.deepEqual(new Set(offers.map(o => o.entryId)), new Set([first.entryId, second.entryId]))
    await assert.rejects(api('c').bookings.create({ key: 'full', plan }), { code: 'slot_taken' })
    assert.equal((await a.decline(change(await a.get(first.entryId)))).status, 'declined')
    assert.equal((await b.leave(change(await b.get(second.entryId)))).status, 'withdrawn')
    await api('c').bookings.create({ key: 'free', plan })
    await api('d').bookings.create({ key: 'free', plan })
  })

  await t.test('outbox conflict rolls back the engine hold and queue change', async () => {
    const { a, api, scope, match } = await setup()
    const entry = await a.join({ key: 'join', plan })
    await pool.query(`INSERT INTO reserve_waitlist.outbox (event_id, scope, entry_id, revision, status)
      VALUES ($1,$2,$3,2,'offered')`, [randomUUID(), scope, entry.entryId])
    await assert.rejects(match('fail'), { code: '23505' })
    assert.deepEqual(await a.get(entry.entryId), entry)
    await api('c').bookings.create({ key: 'free', plan })
  })

  await t.test('a cancelled series occurrence frees the shared pool for a different owner', async () => {
    await installSeries(pool)
    const { scope, a, match } = await setup()
    const ctx = { pool, scope, actor: 'series-owner', clock }
    const { seriesId } = await createSeries(ctx, { key: 'course',
      plan: visits([{ ...stage, resource: 'staff1' }]),
      rule: { first: '2032-01-05', time: '09:00', timeZone: 'UTC', frequency: 'daily', count: 2 } })
    await a.join({ key: 'join', plan })
    assert.equal(await match('occupied'), null)
    await changeOccurrence(ctx, { seriesId, key: 'remove', index: 0, revision: 1, bookingRevision: 1, action: 'cancel' })
    const offer = await match('released')
    assert.equal((await a.accept(change(offer))).status, 'accepted')
  })
})
