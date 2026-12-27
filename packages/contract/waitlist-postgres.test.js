import { verifyWaitlistShutdown } from './waitlist-shutdown.ts'
import assert from 'node:assert/strict'
import { createHmac, randomUUID } from 'node:crypto'
import test from 'node:test'
import { Pool } from 'pg'
import { webhooks } from '@akariworks/reserve-webhooks'
import { createAdmin } from '@akariworks/reserve/admin'
import { createReserve } from '@akariworks/reserve'
import { createPostgresStorage, withPostgresScope, withPostgresTransaction } from '@akariworks/reserve-postgres'
import { changeOccurrence, createSeries, installSeries } from '@akariworks/reserve-recurrence'
import { createWaitlist, installWaitlist, waitlistOwnerInTransaction } from '@akariworks/reserve-waitlist'
import { catalog, clock, roomCatalog, stage, visits } from './fixtures.ts'
import { waitForLock } from './postgres-lock.ts'
import { installTestPostgres } from './postgres-setup.ts'
import { window, clientFor } from './waitlist-fixture.js'
import { matchDispatcher } from '../examples/waitlist/dispatch.ts'

const plan = visits([stage])
const change = ({ entryId, revision }, key = 'finish') => ({ entryId, revision, key })
const url = process.env.RESERVE_TEST_PG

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

  function measure(t, pattern) {
    const measured = new Pool({ connectionString: url, max: 1, statement_timeout: 2000 })
    t.after(() => measured.end())
    const statements = []
    measured.on('connect', client => {
      const query = client.query.bind(client)
      client.query = (sql, ...args) => {
        if (typeof sql === 'string' && pattern.test(sql)) statements.push(sql)
        return query(sql, ...args)
      }
    })
    return { measured, statements }
  }

  async function setup({ capacity = 1, pendingMs, data = catalog() } = {}) {
    const scope = randomUUID()
    const storage = createPostgresStorage(pool, { scope })
    for (const resource of data.resources) resource.quantity = capacity
    await createAdmin(storage).catalog.apply(data)
    let time = clock()
    const reserve = { clock: () => time, settings: { holdMs: 300000, pendingMs }, outbox: ['mail'] }
    const queue = createWaitlist({ scope, pool, reserve })
    const api = owner => createReserve({ ...reserve, storage: () => storage }).forRequest({ scope, principal: owner })
    const match = key => queue.match({ plan, key })
    const events = async () => (await pool.query(
      'SELECT status FROM reserve_waitlist.outbox WHERE scope=$1 ORDER BY revision', [scope])).rows.map(r => r.status)
    return { scope, reserve, queue, api, match, events, set: value => { time = value },
      a: queue.forOwner('a'), b: queue.forOwner('b') }
  }

  await t.test('matching and acceptance preserve the owner and record each authorized executor once', async () => {
    const { scope, reserve, a, b, api, queue } = await setup()
    const entry = await a.join({ key: 'join', plan })
    const input = { key: 'offer', plan }
    const worker = context => createWaitlist({ pool, scope, reserve, context })
    const denied = worker(() => ({ principal: 'staff' }))
    await assert.rejects(denied.match(input), { code: 'forbidden', status: 403 })
    await assert.rejects(worker(() => ({ principal: 'staff', grants: null })).match(input),
      { code: 'forbidden', status: 403 })
    for (const extra of [{ owner: 'b' }, { scope: 'different' }])
      await assert.rejects(worker(() => extra).match(input), { code: 'invalid_context' })
    assert.deepEqual(await a.get(entry.entryId), entry)
    const calls = []
    const context = (owner, operation) => {
      calls.push([owner, operation])
      return { principal: operation === 'match' ? 'worker' : 'staff', grants: { actForOwner: true } }
    }
    const offer = await worker(context).match(input)
    assert.deepEqual(await queue.match(input), offer)
    const command = change(offer)
    await assert.rejects(b.accept(command), { code: 'not_found' })
    await assert.rejects(denied.forOwner('a').accept(command), { code: 'forbidden' })
    assert.deepEqual(await a.get(entry.entryId), offer)
    const accepted = await withPostgresScope(pool, tx =>
      waitlistOwnerInTransaction(tx, { scope, owner: 'a', reserve, context }).accept(command))
    assert.equal(accepted.status, 'committed')
    assert.deepEqual(await a.accept(command), accepted.value)
    await assert.rejects(b.accept(command), { code: 'not_found' })
    assert.deepEqual(calls, [['a', 'match'], ['a', 'accept']])
    const { booking } = accepted.value
    const view = await api('a').bookings.get({ id: booking.id })
    assert.equal(view.id, booking.id)
    for (const actor of ['staff', 'worker', 'b'])
      await assert.rejects(api(actor).bookings.get({ id: booking.id }), { code: 'not_found' })
    const rows = await pool.query("SELECT body->>'action' op, body->>'principal' principal FROM reserve_core.events WHERE scope=$1 ORDER BY op", [scope])
    assert.deepEqual(rows.rows, [{ op: 'convert', principal: 'staff' }, { op: 'hold', principal: 'worker' }])
  })

  await t.test('withdrawal and decline only attribute engine writes and keep owner limits', async () => {
    for (const action of ['decline', 'leave']) {
      const { scope, reserve, a } = await setup()
      const calls = []
      const worker = createWaitlist({ pool, scope, reserve: { ...reserve, constraints: { maxActivePerOwner: 1 } },
        context(owner, op) {
          calls.push([owner, op])
          return { principal: op === 'match' ? 'matcher' : 'operator', grants: { actForOwner: true } }
        } })
      const entry = await a.join({ key: 'join', plan })
      const [offer] = (await worker.poll()).offers
      assert.equal(offer.entryId, entry.entryId)
      const later = { key: 'later', plan: visits([{ ...stage, startTime: '2032-01-05T11:00Z' }]) }
      await a.join(later)
      await assert.rejects(worker.match(later), { code: 'owner_limit' })
      const closed = await worker.forOwner('a')[action](change(offer))
      assert.deepEqual(await a[action](change(offer)), closed)
      assert.deepEqual(calls, [['a', 'match'], ['a', 'match'], ['a', action]])
      const rows = await pool.query("SELECT body->>'action' op, body->>'principal' principal FROM reserve_core.events WHERE scope=$1 ORDER BY op", [scope])
      assert.deepEqual(rows.rows, [{ op: 'hold', principal: 'matcher' }, { op: 'release', principal: 'operator' }])
    }
  })

  await t.test('an invalid join time writes no event and leaves the key reusable', async () => {
    const { a, events, set } = await setup()
    const input = { key: 'join', plan }
    for (const now of [-8_640_000_000_000_001, 8_640_000_000_000_001]) {
      set(now)
      await assert.rejects(a.join(input), { code: 'invalid_clock' })
    }
    assert.deepEqual(await events(), [])
    set(clock())
    const result = await a.join(input)
    set(Number.MAX_SAFE_INTEGER)
    assert.deepEqual(await a.join(input), result)
    assert.deepEqual(await events(), ['waiting'])
  })

  await t.test('empty matches remain retryable while empty expiry batches replay', async () => {
    const { a, match, queue, events, set } = await setup()
    assert.equal(await match('retry'), null)
    const { entryId } = await a.join({ key: 'join', plan })
    const offer = await match('retry')
    assert.equal(offer.entryId, entryId)
    assert.deepEqual(await queue.expire({ key: 'tick' }), [])
    set(offer.expiresAt + 1)
    assert.deepEqual(await queue.expire({ key: 'tick' }), [])
    await assert.rejects(queue.expire({ key: 'tick', limit: 1 }), { code: 'key_reused', status: 409 })
    const expired = await queue.expire({ key: 'next' })
    assert.deepEqual(expired.map(row => row.entryId), [entryId])
    assert.deepEqual(await match('retry'), offer)
    assert.deepEqual(await events(), ['waiting', 'offered', 'expired'])
  })

  await t.test('a stored plan without an optional guest count produces a normalized offer', async () => {
    const { scope, a, match } = await setup()
    const { entryId } = await a.join({ key: 'join', plan })
    await pool.query(`UPDATE reserve_waitlist.entries SET state = state #- '{plan,steps,0,guestCount}'
      WHERE scope=$1 AND entry_id=$2`, [scope, entryId])
    const offer = await match('offer')
    assert.equal(offer.plan.steps[0].guestCount, 1)
    assert.deepEqual(await a.get(entryId), offer)
  })

  await t.test('joined offer acceptance rolls back with host writes and replays after commit', async () => {
    const { scope, reserve, a, match, events, set } = await setup()
    await a.join({ key: 'join', plan })
    const offer = await match('offer')
    const request = change(offer)
    const bind = tx => waitlistOwnerInTransaction(tx, { scope, owner: 'a', reserve })
    let detached
    await assert.rejects(withPostgresTransaction(pool, async tx => {
      detached = bind(tx)
      assert.deepEqual(await detached.get(offer.entryId), offer)
      const accepted = await detached.accept(request)
      assert.equal((await tx.storage(scope).claim(accepted.booking.id)).status, 'pending')
      throw Error('host write failed')
    }), /host write failed/)
    await assert.rejects(detached.get(offer.entryId), { code: 'transaction_lost' })
    assert.deepEqual(await a.get(offer.entryId), offer)
    assert.deepEqual(await events(), ['waiting', 'offered'])
    const result = await withPostgresTransaction(pool, tx => bind(tx).accept(request))
    const replay = await withPostgresScope(pool, tx => bind(tx).accept(request))
    assert.deepEqual(replay, { status: 'committed', value: result, cleanup: [] })
    set(offer.expiresAt)
    assert.deepEqual(await a.accept(request), result)
    assert.deepEqual(await events(), ['waiting', 'offered', 'accepted'])
  })

  await t.test('an unfinished acceptance cannot replay a receipt on a released connection', async () => {
    const { scope, reserve, a, match } = await setup()
    await a.join({ key: 'join', plan })
    const request = change(await match('offer'))
    const accepted = await a.accept(request)
    const locked = Promise.withResolvers()
    const resume = Promise.withResolvers()
    let replay, released = false
    try {
      await assert.rejects(withPostgresTransaction(pool, async tx => {
        // Delay delivery of the lock result until the host has rolled back.
        const client = {
          async query(...args) {
            assert.equal(released, false, 'query on a released connection')
            const result = await tx.client.query(...args)
            locked.resolve()
            await resume.promise
            return result
          },
        }
        const owner = waitlistOwnerInTransaction({ ...tx, client }, { scope, owner: 'a', reserve })
        replay = owner.accept(request)
        await Promise.race([locked.promise, replay])
      }), { code: 'transaction_lost' })
    } finally {
      released = true
      resume.resolve()
    }
    await assert.rejects(replay, { code: 'transaction_lost' })
    assert.deepEqual(await a.accept(request), accepted)
  })

  await t.test('inconsistent offer receipts abort acceptance and roll back host writes', async () => {
    const { scope, reserve, a, match, events } = await setup()
    await a.join({ key: 'join', plan })
    const offer = await match('offer')
    for (const patch of [null, { status: 'released' }, { expiresAt: offer.expiresAt + 1 }]) {
      await assert.rejects(withPostgresTransaction(pool, async tx => {
        await tx.client.query(`UPDATE reserve_waitlist.entries SET hold = hold || $3::jsonb
          WHERE scope=$1 AND entry_id=$2`, [scope, offer.entryId, patch])
        const owner = waitlistOwnerInTransaction(tx, { scope, owner: 'a', reserve })
        await assert.rejects(owner.accept(change(offer)), { message: 'Inconsistent waitlist offer' })
      }), { message: 'Inconsistent waitlist offer' })
      assert.deepEqual(await events(), ['waiting', 'offered'])
    }
    assert.equal((await a.accept(change(offer))).status, 'accepted')
  })

  await t.test('caught offer failure still aborts the host transaction', async () => {
    const { scope, reserve, a, match } = await setup()
    await a.join({ key: 'join', plan })
    const offer = await match('offer')
    await assert.rejects(withPostgresTransaction(pool, async tx => {
      const wrong = waitlistOwnerInTransaction(tx, { scope, owner: 'b', reserve })
      await assert.rejects(wrong.accept(change(offer)), { code: 'not_found' })
    }), { code: 'not_found' })
    assert.deepEqual(await a.get(offer.entryId), offer)
  })

  await t.test('caught input validation errors roll back earlier offer acceptance', async () => {
    const { scope, reserve, a, match, events } = await setup()
    await a.join({ key: 'join', plan })
    const offer = await match('offer')
    for (const [invalid, code] of [
      [{ revision: 0 }, 'invalid_input'],
      [{ key: '' }, 'invalid_input'],
      [{ owner: 'other' }, 'unknown_field'],
    ]) {
      await assert.rejects(withPostgresTransaction(pool, async tx => {
        const customer = waitlistOwnerInTransaction(tx, { scope, owner: 'a', reserve })
        await customer.accept(change(offer))
        await assert.rejects(customer.accept({ ...change(offer), ...invalid }), { code })
      }), { code })
      assert.deepEqual(await a.get(offer.entryId), offer)
      assert.deepEqual(await events(), ['waiting', 'offered'])
    }
  })

  await t.test('a dispatched replay of a declined offer cannot suppress a new match for that slot', async () => {
    const { a, b, scope, queue, events } = await setup({ data: roomCatalog() })
    const dispatch = matchDispatcher(scope, queue, { concurrency: 2, maxOutstanding: 3 })
    const slot = { serviceId: 'other', from: stage.startTime, to: '2032-01-05T09:01Z' }
    const first = { key: 'first', window: { ...slot, resourceSets: [['staff0', 'room-a'], ['staff0', 'room-b']] } }
    const second = { key: 'second', window: { ...slot, resourceSets: [['staff0', 'room-b']] } }
    await a.join(first)
    const waiting = await b.join(second)
    const offer = await dispatch(first, 'staff0')
    assert.equal(await dispatch(second, 'staff0'), null)
    await a.decline(change(offer))

    const [replay, , fresh] = await Promise.all([
      dispatch(first, 'staff0'),
      assert.rejects(dispatch({ ...second, key: first.key }, 'staff0'), { code: 'key_reused' }),
      dispatch(second, 'staff0'),
    ])
    assert.deepEqual(replay, offer)
    assert.equal((await a.get(offer.entryId)).status, 'declined')
    assert.equal(fresh.entryId, waiting.entryId)
    assert.deepEqual(await b.get(waiting.entryId), fresh)
    assert.deepEqual(await events(), ['waiting', 'waiting', 'offered', 'offered', 'declined'])
  })

  await t.test('priority, scope, command identity and replay after conversion', async () => {
    const { queue, a, b, match, api, scope, set, events } = await setup()
    const request = { key: 'join "a", 01', plan }
    const [first, retry] = await Promise.all([a.join(request), a.join(request)])
    assert.deepEqual(first, retry)
    assert.deepEqual(await events(), ['waiting'])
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

  await t.test('acceptance starts a separate confirmation window before the next offer', async () => {
    const { a, b, api, match, set } = await setup({ pendingMs: 1000 })
    await a.join({ key: 'first', plan })
    set(clock() + 1)
    const second = await b.join({ key: 'second', plan })
    const offer = await match('open')
    set(offer.expiresAt - 1)
    const accepted = await a.accept(change(offer))
    const { id, revision, expiresAt } = accepted.booking
    assert.equal(expiresAt, offer.expiresAt + 999)
    set(expiresAt - 1)
    assert.equal(await match('occupied'), null)
    set(expiresAt)
    assert.equal((await match('available')).entryId, second.entryId)
    assert.deepEqual(await a.accept(change(offer)), accepted)
    assert.equal((await api('a').bookings.get({ id })).status, 'expired')
    await assert.rejects(api('a').bookings.confirm({ id, revision, key: 'late' }), { code: 'pending_expired' })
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

  await t.test('poll selects distinct queues, skips expired and foreign rows and does no replay I/O', async t => {
    const { scope, queue, a, b, set, reserve } = await setup()
    const other = await setup()
    await other.a.join({ plan, key: 'foreign' })
    for (let i = 0; i < 5; i++) {
      const startTime = new Date(Date.parse(stage.startTime) + i * 86400000).toISOString()
      const request = { key: String(i), plan: visits([{ ...stage, startTime }]) }
      await a.join(request)
      await queue.forOwner('priority', 10).join(request)
      await b.join(request)
    }
    set(Date.parse(stage.startTime))
    const { rows } = await pool.query(`SELECT queue, entry_id FROM reserve_waitlist.entries
      WHERE scope=$1 AND owner_id='priority' AND due_at>$2 ORDER BY queue`, [scope, Date.parse(stage.startTime)])
    assert.equal(rows.length, 4)
    const { measured, statements } = measure(t, /reserve_waitlist\.commands/)
    const worker = createWaitlist({ pool: measured, scope, reserve })
    const first = await worker.poll({ limit: 2 })
    assert.equal(first.expired.length, 2)
    assert.equal(first.after, rows[1].queue)
    const second = await worker.poll({ after: first.after, limit: 3 })
    assert.equal(second.after, null)
    assert.deepEqual([...first.errors, ...second.errors], [])
    assert.deepEqual([...first.offers, ...second.offers].map(o => o.entryId), rows.map(r => r.entry_id))
    assert.deepEqual((await worker.poll()).offers, [])
    assert.deepEqual(statements, [])
    assert.equal((await pool.query(`SELECT event_id FROM reserve_waitlist.outbox
      WHERE scope=$1 AND status='offered'`, [scope])).rowCount, 4)
  })

  await t.test('expiry writes one atomic batch, skips locks and replays in deadline order', async t => {
    const { scope, a, b, set, queue } = await setup()
    const first = await a.join({ key: 'one', plan })
    const second = await b.join({ key: 'two', plan })
    const later = await a.join({ key: 'later', plan: visits([{ ...stage, startTime: '2032-01-05T11:00Z' }]) })
    const now = Date.parse('2032-01-05T11:00Z')
    set(now)
    const { measured, statements } = measure(t, /INSERT INTO reserve_waitlist\.outbox/)
    const worker = createWaitlist({ pool: measured, scope, reserve: { clock: () => now } })
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      await client.query('SELECT 1 FROM reserve_waitlist.entries WHERE scope=$1 AND entry_id=$2 FOR UPDATE',
        [scope, first.entryId])
      const expired = await worker.expire({ key: 'batch' })
      assert.deepEqual(expired.map(r => r.entryId), [second.entryId, later.entryId])
      assert.deepEqual(await worker.expire({ key: 'batch' }), expired)
      assert.equal(statements.length, 1)
      assert.equal((await pool.query(`SELECT event_id FROM reserve_waitlist.outbox
        WHERE scope=$1 AND revision=2 AND status='expired'`, [scope])).rowCount, 2)
    } finally {
      await client.query('ROLLBACK')
      client.release()
    }
    assert.deepEqual((await queue.expire({ key: 'rest' })).map(r => r.entryId), [first.entryId])
  })

  await t.test('a locked head defers only its queue during poll and never promotes a lower priority', async () => {
    const { scope, queue, a, match } = await setup({ capacity: 2 })
    const lower = await a.join({ key: 'low', plan })
    const head = await queue.forOwner('priority', 10).join({ key: 'high', plan })
    const other = await a.join({ key: 'other', plan: visits([{ ...stage, service: 'other', resource: 'staff1' }]) })
    const client = await pool.connect()
    const bounded = new Pool({ connectionString: url, max: 1, statement_timeout: 2000 })
    try {
      await client.query('BEGIN')
      await client.query('SELECT 1 FROM reserve_waitlist.entries WHERE scope=$1 AND entry_id=$2 FOR UPDATE',
        [scope, head.entryId])
      const scan = createWaitlist({ pool: bounded, scope, reserve: { clock } })
      const page = await scan.poll({ diagnostics: true })
      assert.deepEqual(page.diagnostics.map(d => d.outcome).sort(), ['deferred', 'offered'])
      assert.deepEqual(page.errors, [])
      assert.deepEqual(page.offers.map(row => row.entryId), [other.entryId])
      assert.deepEqual(await a.get(lower.entryId), lower)
    } finally {
      await client.query('ROLLBACK')
      client.release()
      await bounded.end()
    }
    const next = await queue.poll()
    assert.deepEqual(next.offers.map(row => row.entryId), [head.entryId])
    assert.equal((await match('second-place')).entryId, lower.entryId)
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
    const worker = createWaitlist({ pool, scope, reserve: { clock, constraints: { requiredCalendars: [{ code: source.code, maxAgeMs: source.maxAgeMs }] } },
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

  await t.test('one intention across disjoint starts skips gaps and never creates two holds', async () => {
    const { a, queue, api, scope, events } = await setup()
    const client = clientFor(a)
    const range = (from, to) => ({ from: '2032-01-05T' + from + 'Z', to: '2032-01-05T' + to + 'Z' })
    const early = range('09:00', '10:00')
    const late = range('13:00', '14:00')
    const input = { key: 'multi', window: { ...window, ...late, additionalRanges: [early] } }
    const joined = await client.join(input)
    assert.equal(joined.window.from, stage.startTime)
    assert.equal(joined.window.additionalRanges.length, 1)
    const reordered = { ...window, ...early, additionalRanges: [late, range('13:00', '13:30')] }
    assert.deepEqual(await client.join({ key: 'multi', window: reordered }), joined)
    await assert.rejects(client.join({ key: 'multi', window }), { code: 'key_reused' })
    await api('public').bookings.create({ key: 'taken', plan })
    const results = await Promise.all([
      queue.match({ key: 'first', window: reordered }), queue.match({ ...input, key: 'second' }),
      queue.poll().then(page => page.offers[0]),
    ])
    const offers = results.filter(Boolean)
    assert.equal(offers.length, 1)
    assert.equal(offers[0].plan.steps[0].startTime, '2032-01-05T13:00:00.000Z')
    assert.deepEqual(await events(), ['waiting', 'offered'])
    assert.equal((await pool.query("SELECT ref FROM reserve_core.claims WHERE scope=$1 AND body->>'status'='held'", [scope])).rowCount, 1)
    assert.equal((await client.accept(change(offers[0]))).status, 'accepted')
  })

  const rooms = { from: window.from, to: '2032-01-05T09:01Z', serviceId: 'other',
    resourceSets: [['staff0', 'room-b'], ['staff0', 'room-a']] }
  const teamPlan = (...resourceIds) => ({
    steps: [{ id: 'visit', startTime: stage.startTime, serviceId: 'other', resourceIds }],
  })

  await t.test('the earliest complete team wins across ranges, replay and concurrent matches', async () => {
    const { a, queue, api, events } = await setup({ data: roomCatalog() })
    const client = clientFor(a)
    const choice = { ...rooms, to: window.to, additionalRanges: [
      { from: '2032-01-05T13:00Z', to: '2032-01-05T14:00Z' },
    ] }
    const joined = await client.join({ key: 'join', window: choice })
    const sorted = { ...choice, resourceSets: [['room-a', 'staff0'], ['room-b', 'staff0']] }
    assert.deepEqual(joined.window.resourceSets, sorted.resourceSets)
    assert.deepEqual(await client.join({ key: 'join', window: sorted }), joined)
    await assert.rejects(client.join({ key: 'join', window: { ...choice,
      resourceSets: [choice.resourceSets[0]] } }), { code: 'key_reused' })
    await api('public').bookings.create({ key: 'busy', plan: teamPlan('staff1', 'room-a') })
    const offers = (await Promise.all([
      queue.match({ key: 'first', window: choice }), queue.match({ key: 'second', window: sorted }),
      queue.poll().then(page => page.offers[0]),
    ])).filter(Boolean)
    assert.equal(offers.length, 1)
    const [offer] = offers
    assert.equal(offer.entryId, joined.entryId)
    assert.equal(offer.plan.steps[0].startTime, stage.startTime)
    assert.deepEqual(offer.plan.steps[0].resourceIds, ['room-b', 'staff0'])
    const accepted = await client.accept(change(offer))
    assert.deepEqual(accepted.plan, offer.plan)
    const stored = await api('a').bookings.get({ id: accepted.booking.id })
    assert.deepEqual(stored.plan.steps[0].resourceIds, ['room-b', 'staff0'])
    assert.deepEqual(await events(), ['waiting', 'offered', 'accepted'])
  })

  await t.test('server selection policy still applies and a required pool is allocated once', async () => {
    const { scope, reserve } = await setup({ data: roomCatalog() })
    const worker = createWaitlist({ pool, scope, reserve, context: () => ({ policies: { booking: [{
      code: 'qualified', allowsSelection: ({ resourceIds }) => resourceIds.includes('room-b'), allows: () => true,
    }] } }) })
    const customer = worker.forOwner('customer')
    const choice = { ...rooms, serviceId: 'visit', guestCount: 2,
      resourceSets: [['staff0'], ['staff0', 'room-a', 'pool'], ['staff0', 'room-b', 'pool']] }
    await customer.join({ key: 'join', window: choice })
    const offer = await worker.match({ key: 'offer', window: choice })
    const { booking } = await customer.accept(change(offer))
    const claim = await createPostgresStorage(pool, { scope }).claim(booking.id)
    assert.deepEqual(claim.lines.map(line => line.resource).sort(), ['pool', 'room-b', 'staff0'])
    assert.ok(claim.lines.every(line => line.guestCount === 2))
  })

  await t.test('poll never mixes a free employee and room from different allowed teams', async () => {
    const { a, queue, api } = await setup({ data: roomCatalog() })
    const choice = { ...rooms, resourceSets: [['staff0', 'room-a'], ['staff1', 'room-b']] }
    const joined = await a.join({ key: 'join', window: choice })
    const taken = await api('public').bookings.create({ key: 'busy', plan: teamPlan('staff0', 'room-b') })
    const page = await queue.poll({ diagnostics: true })
    assert.deepEqual(page.diagnostics.map(row => row.outcome), ['no_start'])
    assert.deepEqual(await a.get(joined.entryId), joined)
    await api('public').bookings.cancel({ key: 'free', id: taken.id, revision: taken.revision })
    const offer = await queue.match({ key: 'next', window: choice })
    assert.deepEqual(offer.plan.steps[0].resourceIds, ['room-a', 'staff0'])
  })

  await t.test('a team hold waits for a concurrent room booking and retries in a fresh transaction', async t => {
    const { a, scope, reserve, events, api } = await setup({ data: roomCatalog() })
    const joined = await a.join({ key: 'join', window: rooms })
    const application = randomUUID()
    const independent = new Pool({ connectionString: url, max: 1, application_name: application, statement_timeout: 10000 })
    t.after(() => independent.end())
    const worker = createWaitlist({ pool: independent, scope, reserve })
    let pending
    await withPostgresTransaction(pool, async tx => {
      const { rows: [{ pid }] } = await tx.client.query('SELECT pg_backend_pid() AS pid')
      const publicApi = createReserve({ ...reserve, storage: () => tx.storage(scope) })
        .forRequest({ scope, principal: 'public' })
      await publicApi.bookings.create({ key: 'book', plan: teamPlan('staff1', 'room-a') })
      // The room is the only resource shared by these two writers.
      pending = worker.poll({ diagnostics: true })
      await waitForLock(pool, pending, { application, blocker: pid, operation: 'room hold' })
    })
    const page = await pending
    assert.deepEqual(page.diagnostics.map(row => row.outcome), ['slot_taken'])
    assert.deepEqual(await a.get(joined.entryId), joined)
    assert.deepEqual(await events(), ['waiting'])
    const offer = await worker.match({ key: 'retry', window: rooms })
    assert.deepEqual(offer.plan.steps[0].resourceIds, ['room-b', 'staff0'])
    await assert.rejects(api('other').bookings.create({ key: 'taken', plan: teamPlan('staff0', 'room-b') }),
      { code: 'slot_taken' })
    assert.deepEqual(await events(), ['waiting', 'offered'])
  })

  await t.test('native multi-window reads are scoped to one head and one covered day', async t => {
    const { scope, a, api } = await setup()
    const { measured, statements } = measure(t, /FROM reserve_core\.(catalog|allocations)\b/)
    const worker = createWaitlist({ pool: measured, scope, reserve: { clock } })
    const range = (day, hour) => ({ from: '2032-01-' + day + 'T' + hour + ':00Z',
      to: '2032-01-' + day + 'T' + hour + ':15Z' })
    const choice = { ...window, ...range('05', '06'), additionalRanges: [
      range('05', '07'), range('05', '08'), range('05', '09'), range('10', '08'),
    ] }
    const joined = await a.join({ key: 'join', window: choice })
    const taken = await api('public').bookings.create({ key: 'taken', plan })
    const page = await worker.poll({ diagnostics: true })
    assert.deepEqual(page.diagnostics.map(d => d.outcome), ['no_start'])
    assert.equal(statements.filter(s => s.includes('FROM reserve_core.catalog')).length, 2)
    assert.equal(statements.filter(s => s.includes('FROM reserve_core.allocations')).length, 2)
    // A later poll must see cancellation and stop before the uncovered day.
    await api('public').bookings.cancel({ key: 'free', id: taken.id, revision: taken.revision })
    const limited = createWaitlist({ pool: measured, scope, reserve: { clock }, context: () => ({
      providers: [{ code: 'local', version: 'v1', asOf: clock(), maxAgeMs: 1000, intervals: [],
        coverage: { from: Date.parse('2032-01-05'), to: Date.parse('2032-01-06') } }],
    }) })
    statements.length = 0
    const offer = await limited.match({ key: 'retry', window: choice })
    assert.equal(offer.entryId, joined.entryId)
    assert.equal(offer.plan.steps[0].startTime, stage.startTime)
    // The hold checks occupancy again after locking the resources.
    assert.equal(statements.filter(s => s.includes('FROM reserve_core.allocations')).length, 2)
  })

  await t.test('touching ranges share a queue with a single window and expiry uses the final bound', async () => {
    const { queue, a, b, set } = await setup()
    const split = { ...window, to: '2032-01-05T10:00Z', additionalRanges: [
      { from: '2032-01-05T11:00+01:00', to: window.to },
    ] }
    const joined = await a.join({ key: 'join', window: split })
    assert.deepEqual(await a.join({ key: 'join', window }), joined)
    assert.equal((await queue.match({ key: 'offer', window })).entryId, joined.entryId)
    await a.decline({ key: 'decline', entryId: joined.entryId, revision: 2 })
    const later = { from: '2032-01-07T09:00Z', to: '2032-01-07T10:00Z' }
    const input = { window: { ...window, additionalRanges: [later] }, key: 'later' }
    const entry = await b.join(input)
    set(Date.parse(window.to))
    assert.deepEqual(await queue.expire({ key: 'still-waiting' }), [])
    set(Date.parse(later.to))
    const [expired] = await queue.expire({ key: 'expired' })
    assert.equal(expired.entryId, entry.entryId)
    assert.deepEqual(expired.window, entry.window)
  })

  await t.test('poll separates an occupied fixed plan from a window without a start', async () => {
    const { queue, a, api } = await setup()
    await api('public').bookings.create({ key: 'reserved', plan })
    await a.join({ key: 'exact', plan })
    await a.join({ key: 'flex', window: { ...window, to: '2032-01-05T10:00Z' } })
    const page = await queue.poll({ diagnostics: true })
    assert.deepEqual(page.errors, [])
    assert.deepEqual(page.offers, [])
    assert.deepEqual(page.diagnostics.map(d => d.outcome).sort(), ['no_start', 'slot_taken'])
  })

  await t.test('the head stays first through calendar failures and its age is observable', async () => {
    const { scope, reserve, set } = await setup()
    const source = { code: 'calendar', version: 'v1', maxAgeMs: 1000, intervals: [], coverage: 'complete' }
    const worker = createWaitlist({ pool, scope, reserve: { ...reserve,
      constraints: { requiredCalendars: [{ code: source.code, maxAgeMs: source.maxAgeMs }] } },
      context: owner => ({ providers: owner === 'blocked' ? [] : [{ ...source, asOf: reserve.clock() }] }) })
    const head = worker.forOwner('blocked', 10)
    const entry = await head.join({ key: 'first', plan })
    const next = await worker.forOwner('next').join({ key: 'second', plan })
    for (const headAgeMs of [5000, 10000]) {
      set(clock() + headAgeMs)
      const page = await worker.poll({ diagnostics: true })
      assert.deepEqual(page.offers, [])
      assert.deepEqual(page.diagnostics, [{ queue: page.errors[0].queue, outcome: 'error', headAgeMs, code: 'calendar_unavailable' }])
    }
    await head.leave(change(entry))
    const page = await worker.poll({ diagnostics: true })
    assert.equal(page.offers[0].entryId, next.entryId)
    assert.equal(page.diagnostics[0].outcome, 'offered')
  })

  await t.test('HTTP client finds the earliest available start in a half-open window', async () => {
    const { a, queue, api } = await setup()
    const client = clientFor(a)
    await api('other').bookings.create({ key: 'block', plan })
    const joined = await client.join({ key: 'join', window })
    assert.deepEqual(await client.join({ key: 'join', window: { ...window,
      from: '2032-01-05T10:00+01:00', resourceIds: ['staff0','staff1'] } }), joined)
    const narrow = { ...window, to: '2032-01-05T10:00Z' }
    await client.join({ key: 'narrow', window: narrow })
    assert.equal(await queue.match({ key: 'none', window: narrow }), null)
    const page = await queue.poll()
    assert.deepEqual(page.errors, [])
    assert.equal(page.offers.length, 1)
    const { entryId } = joined
    const offer = await client.get({ entryId })
    assert.equal(offer.plan.steps[0].startTime, '2032-01-05T10:00:00.000Z')
    assert.equal((await client.accept(change(offer))).status, 'accepted')
  })

  await t.test('a window crossing the Warsaw clock change respects local working hours', async () => {
    const { scope } = await setup()
    const worker = createWaitlist({ pool, scope, reserve: { clock }, context: () => ({ timezone: 'Europe/Warsaw' }) })
    const input = { key: 'window', window: { ...window,
      from: '2032-03-27T18:00+01:00', to: '2032-03-28T10:00+02:00' } }
    await worker.forOwner('a').join(input)
    const result = await worker.match(input)
    assert.equal(result.plan.steps[0].startTime, '2032-03-28T07:00:00.000Z')
  })

  await t.test('each transition writes its entry and event together exactly once across replays', async t => {
    const { scope, reserve } = await setup()
    const { measured, statements } = measure(t, /(?:INSERT INTO|UPDATE) reserve_waitlist\.(entries|outbox)/)
    const queue = createWaitlist({ pool: measured, scope, reserve })
    const owner = queue.forOwner('customer')
    const join = () => owner.join({ key: 'join', plan })
    const match = () => queue.match({ key: 'offer', plan })
    const entry = await join()
    const offer = await match()
    const accept = () => owner.accept(change(offer))
    const result = await accept()
    assert.deepEqual(await join(), entry)
    assert.deepEqual(await match(), offer)
    assert.deepEqual(await accept(), result)
    assert.equal(statements.length, 3)
    for (const sql of statements) {
      assert.match(sql, /reserve_waitlist\.entries/)
      assert.match(sql, /INSERT INTO reserve_waitlist\.outbox/)
    }
    const { rows } = await pool.query(`SELECT revision, status, expires_at FROM reserve_waitlist.outbox
      WHERE scope=$1 AND entry_id=$2 ORDER BY revision`, [scope, entry.entryId])
    assert.deepEqual(rows, [
      { revision: 1, status: 'waiting', expires_at: null },
      { revision: 2, status: 'offered', expires_at: String(offer.expiresAt) },
      { revision: 3, status: 'accepted', expires_at: null },
    ])
  })

  await t.test('a delivery uses one outbox statement to lease and one to finish', async t => {
    const { scope, a, reserve } = await setup()
    await a.join({ key: 'join', plan })
    const { measured, statements } = measure(t, /reserve_waitlist\.outbox/)
    const worker = createWaitlist({ pool: measured, scope, reserve,
      webhook: { endpoint: 'https://test.invalid/hook', secret: 'example-signing-key',
        fetch: async () => new Response(null, { status: 204 }) } })
    assert.equal((await worker.drain({ limit: 1 })).delivered, 1)
    assert.equal(statements.length, 2)
    assert.equal((await worker.drain({ limit: 1 })).delivered, 0)
    assert.equal(statements.length, 3)
  })

  await t.test('a locked event blocks its own successor but leaves other entries deliverable', async t => {
    const { scope, a, b, reserve } = await setup()
    const first = await a.join({ key: 'first', plan })
    await a.leave(change(first))
    const other = await b.join({ key: 'other', plan })
    const independent = new Pool({ connectionString: url, max: 1, lock_timeout: 1000 })
    t.after(() => independent.end())
    const sent = []
    const worker = createWaitlist({ pool: independent, scope, reserve,
      webhook: { endpoint: 'https://test.invalid/hook', secret: 'example-signing-key',
        fetch: async (_, init) => {
          const { event } = JSON.parse(init.body)
          sent.push([event.entryId, event.revision])
          return new Response(null, { status: 204 })
        } } })
    await withPostgresTransaction(pool, async ({ client }) => {
      const locked = await client.query(`SELECT event_id FROM reserve_waitlist.outbox
        WHERE scope=$1 AND entry_id=$2 AND revision=1 FOR UPDATE`, [scope, first.entryId])
      assert.equal(locked.rowCount, 1)
      assert.equal((await worker.drain()).delivered, 1)
      assert.deepEqual(sent, [[other.entryId, 1]])
    })
    assert.equal((await worker.drain()).delivered, 2)
    assert.deepEqual(sent.slice(1), [[first.entryId, 1], [first.entryId, 2]])
  })

  await t.test('shutdown waits for webhook settlement and preserves the retry budget', () =>
    verifyWaitlistShutdown(options => createWaitlist({ ...options, pool })))

  await t.test('signed webhooks preserve order, retry the same ID and skip stale offers', async () => {
    const { scope } = await setup()
    let time = clock()
    const secret = 'example-signing-key'
    const sent = []
    const worker = createWaitlist({ pool, scope, reserve: { clock: () => time },
      webhook: { endpoint: 'https://example.test/events', secret, fetch: async (url, init) => {
        sent.push(init)
        return new Response(null, { status: sent.length === 1 ? 503 : 204 })
      } } })
    const client = worker.forOwner('a')
    await client.join({ key: 'j', plan })
    const offer = await worker.match({ key: 'm', plan })
    const drains = await Promise.all([worker.drain(), worker.drain()])
    assert.equal(drains[0].retry + drains[1].retry, 1)
    assert.equal(sent.length, 1)
    await client.decline(change(offer))
    time += 1000
    const report = await worker.drain()
    assert.equal(report.delivered, 2)
    assert.equal(report.skipped, 1)
    assert.deepEqual(sent[0].body, sent[1].body)
    assert.deepEqual(sent.map(r => JSON.parse(r.body).event.type), ['waitlist.waiting', 'waitlist.waiting', 'waitlist.declined'])
    for (const request of sent) {
      const body = JSON.parse(request.body)
      assert.equal(body.deliveryId, request.headers['Idempotency-Key'])
      assert.equal(request.headers['X-Reserve-Signature'], 'sha256=' + createHmac('sha256', secret).update(request.body).digest('hex'))
      assert.equal(body.scope, scope)
      assert.equal(body.event.entryId, offer.entryId)
      assert.equal(body.event.plan, undefined)
    }
  })

  await t.test('core and waitlist classify webhook failures consistently', async () => {
    const other = await import('../engine/dist/retry.js?waitlist')
    const fallback = new Proxy(Error('network'), {
      get: (target, key) => typeof key === 'symbol' ? true : Reflect.get(target, key),
    })
    for (const [failure, stopped] of [
      [400, 1], [408, 0], [410, 1], [425, 0], [429, 0], [503, 0],
      [new other.PermanentDeliveryError('stop'), 1], [fallback, 0],
    ]) {
      const { scope } = await setup()
      const webhook = { endpoint: 'https://test.invalid/hook', secret: 'example-signing-key',
        fetch: async () => {
          if (typeof failure !== 'number') throw failure
          return new Response(null, { status: failure })
        } }
      const core = createReserve({ clock, storage: () => createPostgresStorage(pool, { scope }),
        outbox: ['webhooks'], plugins: [webhooks(webhook)] })
      const queue = createWaitlist({ pool, scope, reserve: { clock }, webhook })
      await core.forRequest({ scope, principal: 'customer' }).bookings.create({ key: 'book', plan })
      await queue.forOwner('other').join({ key: 'join', plan })
      assert.equal((await core.outbox.drainOutbox({ scope })).failures.length, 1)
      const health = await core.outbox.inspectOutbox({ scope, consumer: 'webhooks' })
      const report = await queue.drain()
      assert.equal(health.dead, stopped)
      assert.equal(report.stopped, health.dead)
      assert.equal(report.retry, health.retrying)
      assert.equal(report.stopped + report.retry, 1)
    }
  })

  await t.test('a throwing error property cannot strand the waitlist lease', async () => {
    const { scope, a, reserve, set } = await setup()
    const ids = []
    const worker = createWaitlist({ pool, scope, reserve,
      webhook: { endpoint: 'https://test.invalid/hook', secret: 'example-signing-key', fetch: async (_, init) => {
        ids.push(init.headers['Idempotency-Key'])
        if (ids.length === 1) throw new Proxy(Error('network'), {
          has: (target, key) => typeof key === 'symbol' || Reflect.has(target, key),
          get(target, key) {
            if (typeof key === 'symbol') throw Error('unreadable marker')
            return Reflect.get(target, key)
          },
        })
        return new Response(null, { status: 204 })
      } } })
    await a.join({ key: 'join', plan })
    for (const now of [Number.MAX_SAFE_INTEGER, 8_640_000_000_000_000 - 89_999]) {
      set(now)
      await assert.rejects(worker.drain(), { code: 'invalid_clock' })
    }
    assert.deepEqual(ids, [])
    set(clock())
    assert.equal((await worker.drain()).retry, 1)
    set(clock() + 1000)
    assert.equal((await worker.drain()).delivered, 1)
    assert.equal(ids.length, 2)
    assert.equal(ids[0], ids[1])
  })

  await t.test('offer retry backoff never blocks the expiry event past its deadline', async () => {
    const { scope } = await setup()
    let time = clock()
    const sent = []
    const worker = createWaitlist({ pool, scope, reserve: { clock: () => time, settings: { holdMs: 64000 } },
      webhook: { endpoint: 'https://test.invalid/hook', secret: 'example-signing-key', fetch: async (_, init) => {
        const { event } = JSON.parse(init.body)
        sent.push(event)
        return new Response(null, { status: event.status === 'offered' ? 503 : 204 })
      } } })
    await worker.forOwner('a').join({ key: 'join', plan })
    const offer = await worker.match({ key: 'match', plan })
    for (const seconds of [0, 1, 3, 7, 15, 31, 63]) {
      time = clock() + seconds * 1000
      assert.equal((await worker.drain()).retry, 1)
      assert.equal((await worker.drain()).retry, 0)
    }
    time = offer.expiresAt
    const results = await Promise.all([worker.expire({ key: 'tick1' }), worker.expire({ key: 'tick2' })])
    assert.equal(results.flat().length, 1)
    const report = await worker.drain()
    assert.equal(report.skipped, 1)
    assert.equal(report.delivered, 1)
    assert.equal(sent.at(-1).status, 'expired')
    assert.equal(sent.length, 9)
    assert.equal(new Set(sent.map(event => event.eventId)).size, 3)
  })

  await t.test('a rolled-back acknowledgment retries the same event before its successor', async t => {
    const { scope, a, reserve, set } = await setup()
    const first = await a.join({ key: 'join', plan })
    await a.leave(change(first))
    const failing = new Pool({ connectionString: url, max: 1 })
    t.after(() => failing.end())
    failing.on('connect', client => {
      const query = client.query.bind(client)
      client.query = async (sql, ...args) => {
        const result = await query(sql, ...args)
        if (typeof sql === 'string' && sql.includes('UPDATE reserve_waitlist.outbox SET token=NULL'))
          throw Error('ack interrupted')
        return result
      }
    })
    const sent = []
    const worker = pool => createWaitlist({ pool, scope, reserve,
      webhook: { endpoint: 'https://test.invalid/hook', secret: 'example-signing-key',
        fetch: async (_, init) => {
          const { event } = JSON.parse(init.body)
          sent.push([event.eventId, event.revision])
          return new Response(null, { status: 204 })
        } } })
    await assert.rejects(worker(failing).drain(), /ack interrupted/)
    const other = worker(pool)
    set(clock() + 89999)
    assert.equal((await other.drain()).delivered, 0)
    assert.equal(sent.length, 1)
    set(clock() + 90000)
    assert.equal((await other.drain()).delivered, 2)
    const { rows } = await pool.query(`SELECT event_id, revision, attempts, outcome FROM reserve_waitlist.outbox
      WHERE scope=$1 ORDER BY revision`, [scope])
    assert.deepEqual(rows.map(r => [r.attempts, r.outcome]), [[2, 'delivered'], [1, 'delivered']])
    assert.deepEqual(sent, [[rows[0].event_id, 1], [rows[0].event_id, 1], [rows[1].event_id, 2]])
  })

  await t.test('a stale acknowledgment cannot release a live replacement lease or its successor', async t => {
    const { scope, a, reserve, set } = await setup()
    const first = await a.join({ key: 'join', plan })
    await a.leave(change(first))
    const independent = new Pool({ connectionString: url, max: 1, lock_timeout: 1000 })
    t.after(() => independent.end())
    const start = async pool => {
      const ready = Promise.withResolvers()
      const response = Promise.withResolvers()
      t.after(() => response.resolve(new Response(null, { status: 503 })))
      const worker = createWaitlist({ pool, scope, reserve,
        webhook: { endpoint: 'https://test.invalid/hook', secret: 'example-signing-key',
          fetch: async (_, init) => {
            ready.resolve(JSON.parse(init.body).event)
            return response.promise
          } } })
      const done = worker.drain({ limit: 1 })
      const event = await Promise.race([ready.promise, done.then(() => assert.fail('Expected a webhook'))])
      return { event, done, finish: status => response.resolve(new Response(null, { status })) }
    }
    const late = await start(pool)
    set(clock() + 90000)
    const replacement = await start(independent)
    assert.deepEqual(replacement.event, late.event)
    late.finish(204)
    assert.equal((await late.done).lost, 1)
    const sent = []
    const observer = createWaitlist({ pool, scope, reserve,
      webhook: { endpoint: 'https://test.invalid/hook', secret: 'example-signing-key',
        fetch: async (_, init) => {
          sent.push(JSON.parse(init.body).event.revision)
          return new Response(null, { status: 204 })
        } } })
    await observer.drain()
    assert.deepEqual(sent, [])
    replacement.finish(410)
    assert.equal((await replacement.done).stopped, 1)
    assert.equal((await observer.drain()).delivered, 1)
    assert.deepEqual(sent, [2])
  })

  await t.test('permanent webhook failures stop, and a late worker cannot acknowledge a new lease', async () => {
    const { scope } = await setup()
    let time = clock()
    let started, finish
    const ready = new Promise(resolve => { started = resolve })
    const pending = new Promise(resolve => { finish = resolve })
    let calls = 0
    const worker = createWaitlist({ pool, scope, reserve: { clock: () => time },
      webhook: { endpoint: 'https://test.invalid/hook', secret: 'example-signing-key', fetch: async () => {
        if (++calls === 1) {
          started()
          return pending
        }
        return new Response(null, { status: 410 })
      } } })
    await worker.forOwner('a').join({ key: 'join', plan })
    const late = worker.drain({ limit: 1 })
    await ready
    time += 90000
    assert.equal((await worker.drain()).stopped, 1)
    finish(new Response(null, { status: 204 }))
    assert.equal((await late).lost, 1)
    await worker.drain()
    assert.equal(calls, 2)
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
    const { a, b, match, api } = await setup({ capacity: 2 })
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

  await t.test('a single event conflict rolls back the whole expiry batch and its receipt', async () => {
    const { scope, a, b, set, queue } = await setup()
    const first = await a.join({ key: 'one', plan })
    const last = await b.join({ key: 'two', plan: visits([{ ...stage, startTime: '2032-01-05T11:00Z' }]) })
    set(Date.parse('2032-01-05T11:00Z'))
    await pool.query(`INSERT INTO reserve_waitlist.outbox (event_id, scope, entry_id, revision, status)
      VALUES ($1,$2,$3,2,'expired')`, [randomUUID(), scope, last.entryId])
    await assert.rejects(queue.expire({ key: 'batch' }), { code: '23505' })
    assert.deepEqual(await a.get(first.entryId), first)
    assert.deepEqual(await b.get(last.entryId), last)
    assert.equal((await pool.query(`SELECT 1 FROM reserve_waitlist.outbox
      WHERE scope=$1 AND entry_id=$2 AND revision=2`, [scope, first.entryId])).rowCount, 0)
    assert.equal((await queue.expire({ key: 'batch', limit: 1 }))[0].entryId, first.entryId)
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

  await t.test('a series and a waitlist hold compete for the last shared unit', async () => {
    await installSeries(pool)
    const { scope, a, events, queue } = await setup()
    const secondDay = visits([{ ...stage, startTime: '2032-01-06T09:00:00Z' }])
    const entry = await a.join({ key: 'join', plan: secondDay })
    const ctx = { pool, scope, actor: 'series-owner', clock, outbox: ['mail'] }
    const buy = { key: 'course', plan: visits([{ ...stage, resource: 'staff1' }]),
      rule: { first: '2032-01-05', time: '09:00', timeZone: 'UTC', frequency: 'daily', count: 2 } }
    const offer = { key: 'match', plan: secondDay }
    const [series, match] = await Promise.allSettled([createSeries(ctx, buy), queue.match(offer)])
    assert.equal(match.status, 'fulfilled')
    const won = series.status === 'fulfilled'
    if (won) {
      assert.equal(match.value, null)
      assert.deepEqual(await a.get(entry.entryId), entry)
      assert.deepEqual(await createSeries(ctx, buy), series.value)
    } else {
      assert.equal(series.reason.code, 'slot_taken')
      assert.equal(series.reason.occurrence, 1)
      assert.equal(match.value.entryId, entry.entryId)
      assert.deepEqual(await queue.match(offer), match.value)
    }
    assert.deepEqual(await events(), won ? ['waiting'] : ['waiting', 'offered'])
    // The losing series must also roll back its first, uncontested day.
    const expected = won ? 2 : 1
    for (const table of ['claims', 'commands', 'events', 'deliveries', 'allocations']) {
      const rows = await pool.query('SELECT 1 FROM reserve_core.' + table + ' WHERE scope=$1', [scope])
      assert.equal(rows.rowCount, table === 'allocations' ? expected * 2 : expected, table)
    }
    const journal = await pool.query('SELECT 1 FROM reserve_series.creations WHERE scope=$1', [scope])
    assert.equal(journal.rowCount, won ? 1 : 0)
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
