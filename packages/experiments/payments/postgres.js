import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { createWaitlist, installWaitlist } from '@akariworks/reserve-waitlist'
import { receiveStripeEvent } from './inbox.js'
import { createHmac, randomUUID } from 'node:crypto'
import { fork } from 'node:child_process'
import { Pool } from 'pg'
import { createReserve } from '@akariworks/reserve'
import { createReservationEngine } from '@akariworks/reserve/adapter'
import { createPostgresStorage } from '@akariworks/reserve-postgres'
import { installTestPostgres } from '../../contract/postgres-setup.ts'
import { catalog, clock, stage, visits } from '../../contract/fixtures.ts'
import { checkout, installCheckout } from './coordinator.js'
import { simulator } from './simulator.js'
import { adapters } from './adapters.js'

const connectionString = process.env.RESERVE_TEST_PG
assert(connectionString, 'Set RESERVE_TEST_PG to a disposable local reserve_contract database')
const target = new URL(connectionString)
assert(['postgres:', 'postgresql:'].includes(target.protocol))
assert.equal(target.hostname, '127.0.0.1')
assert.equal(target.pathname, '/reserve_contract')
assert.equal(target.search, '')
const pool = new Pool({ connectionString, max: 8 })
after(() => pool.end())
await installTestPostgres(pool)
await installCheckout(pool)
await installWaitlist(pool)

async function fixture({
  paid = false,
  offered = false,
  delayMs = 0,
  deadline = Date.now() + 3600000,
  cancellationNoticeMinutes = 0,
  pendingMs,
} = {}) {
  const scope = randomUUID()
  const store = createPostgresStorage(pool, { scope })
  let now = clock()
  const reserve = (actor, storage = store) =>
    createReservationEngine({
      actor,
      storage,
      clock: () => now,
      cancellationNoticeMinutes,
      pendingMs,
    })
  const admin = createReserve({ storage: () => store, clock }).forAdmin({
    scope,
    grants: { manageCatalog: true },
  })
  await admin.catalog.apply(catalog())
  const plan = visits([stage])
  const api = reserve('buyer')
  const waitlist = {
    reserve: { clock: () => now, settings: { pendingMs }, constraints: { cancellationNoticeMinutes } },
  }
  const queue = createWaitlist({ pool, scope, ...waitlist })
  const buyer = queue.forOwner('buyer')
  if (offered) await buyer.join({ key: 'join', plan })
  const hold = offered
    ? await queue.match({ key: 'match', plan })
    : await api.holds.create({ key: 'hold', plan })
  const target = offered ? { entryId: hold.entryId } : { hold: hold.id }
  const terms = {
    owner: 'buyer',
    ...target,
    revision: hold.revision,
    account: randomUUID(),
    payment: 'pi_test',
    currency: 'PLN',
    amount: 5000,
    priceVersion: 'v1',
    retryUntil: deadline,
  }
  const sim = simulator(
    paid ? { status: 'succeeded', amount_received: 5000, amount_capturable: 0 } : {},
  )
  sim.intent.metadata = { scope, ...target }
  const sdk = adapters.stripe(sim)
  const gateway = {
    read: async () => ({ ...(await sdk.read()), account: terms.account }),
    capture: (amount, key) => {
      assert.equal(amount, 5000)
      return sdk.capture(key)
    },
    refund: sdk.refund,
    issueCredit: sdk.issueCredit,
    listCredits: sdk.listCredits,
    cancel: sdk.cancel,
  }
  const worker = checkout({ pool, scope, reserve, provider: () => gateway, delayMs, waitlist })
  const query = async (sql) => (await pool.query(sql, [scope])).rows
  const attempt = async () =>
    (await query('SELECT * FROM reserve_checkout.attempts WHERE scope=$1'))[0]
  const history = () =>
    query(
      'SELECT h.* FROM reserve_checkout.history h JOIN reserve_checkout.attempts a ON a.id=h.attempt WHERE a.scope=$1 ORDER BY h.generation',
    )
  const expireLease = () =>
    query(
      "UPDATE reserve_checkout.attempts SET lease_until=now()-interval '1 second' WHERE scope=$1",
    )
  function child(intercept, leaseMs) {
    const proc = fork(new URL('./worker.js', import.meta.url), [], { execArgv: [], timeout: 10000 })
    return new Promise((resolve, reject) => {
      let done
      proc.on('error', reject)
      proc.on('exit', (code, signal) => {
        if (signal === 'SIGKILL' && done === 'killed') return resolve(done)
        if (code !== 0 || !done) return reject(Error('Worker exit: ' + (signal ?? code)))
        resolve(done)
      })
      proc.on('message', async (msg) => {
        if (msg.done) {
          done = msg.done
          return
        }
        try {
          assert.equal(msg.account, terms.account)
          assert.equal(msg.payment, terms.payment)
          const result = await gateway[msg.method](...msg.args)
          if (await intercept?.(msg.method, result)) {
            done = 'killed'
            proc.kill('SIGKILL')
          } else proc.send({ result })
        } catch (e) {
          reject(e)
          proc.kill()
        }
      })
      proc.send({ scope, now, leaseMs, cancellationNoticeMinutes, pendingMs })
    })
  }
  return {
    scope,
    waitlist,
    queue,
    buyer,
    query,
    plan,
    reserve,
    worker,
    terms,
    api,
    hold,
    sim,
    store,
    gateway,
    attempt,
    history,
    expireLease,
    child,
    setTime: (value) => {
      now = value
    },
    replace: () => {
      now = hold.expiresAt
      return reserve('other').holds.create({ plan, key: 'new' })
    },
  }
}

test('concurrent admission, immutable terms, scope and payment uniqueness', async () => {
  const f = await fixture()
  await assert.rejects(f.worker.begin({ ...f.terms, owner: 'stranger' }), /Invalid hold/)
  const ids = await Promise.all(Array.from({ length: 16 }, () => f.worker.begin(f.terms)))
  assert.equal(new Set(ids).size, 1)
  for (const diff of [
    { payment: 'different' },
    { amount: 5100 },
    { priceVersion: 'v2' },
    { owner: 'other' },
  ])
    await assert.rejects(f.worker.begin({ ...f.terms, ...diff }), /conflict/)
  const other = await fixture()
  await assert.rejects(other.worker.begin({ ...other.terms, account: f.terms.account }), /conflict/)
  assert.equal(await other.attempt(), undefined)
  await other.worker.begin(other.terms)
  assert.equal(await f.worker.runOne(), 'collect')
  assert.equal((await other.attempt()).phase, 'verify')
})

test('two processes, killed after capture, recovery without another write', async () => {
  const f = await fixture()
  const id = await f.worker.begin(f.terms)
  assert.equal(await f.child(), 'collect')
  assert.equal((await f.store.claim(f.hold.id)).status, 'pending')
  assert.equal(
    await f.child(async (method) => {
      if (method !== 'capture') return false
      assert.equal(await f.child(), 'idle')
      return true
    }, 1500),
    'killed',
  )
  assert.equal(f.sim.intent.amount_received, 5000)
  // Wait on the same clock that grants the lease. Do not repair any rows after SIGKILL.
  await pool.query(
    `SELECT pg_sleep(greatest(0,extract(epoch from lease_until-clock_timestamp())))
    FROM reserve_checkout.attempts WHERE scope=$1`,
    [f.scope],
  )
  assert.equal(await f.child(), 'confirmed')
  assert.equal(await f.worker.begin(f.terms), id)
  assert.equal(await f.child(), 'idle')
  assert.equal((await f.store.claim(f.hold.id)).status, 'confirmed')
  assert.deepEqual(
    f.sim.writes.map((w) => w.key),
    [id + '-capture'],
  )
  assert.deepEqual(
    (await f.history()).map((h) => h.outcome),
    ['converted', 'started', 'confirmed'],
  )
})

test('a late worker cannot overwrite the new generation', async () => {
  const f = await fixture()
  await f.worker.begin(f.terms)
  await f.worker.runOne()
  assert.equal(
    await f.child(async (method) => {
      if (method === 'capture') {
        await f.expireLease()
        assert.equal(await f.child(), 'confirmed')
      }
    }),
    'stale',
  )
  assert.equal((await f.attempt()).phase, 'confirmed')
  assert.equal(f.sim.writes.length, 1)
  const late = (await f.history()).find((h) => !h.applied)
  assert.equal(late.outcome, 'capture_accepted')
})

test('cancel after capture timeout and recover lost refund with the original key', async () => {
  const f = await fixture()
  const id = await f.worker.begin(f.terms)
  assert.equal(await f.worker.runOne(), 'collect')
  f.sim.loseNext('capture')
  assert.equal(await f.worker.runOne(), 'retry')
  await f.api.bookings.cancel({
    id: f.hold.id,
    revision: (await f.attempt()).booking_revision,
    key: 'cancel',
  })
  assert.equal(await f.worker.runOne(), 'compensate')
  f.sim.loseNext('refunds')
  assert.equal(await f.worker.runOne(), 'retry')
  assert.equal(await f.child(), 'refunded')
  assert.deepEqual(
    f.sim.writes.map((w) => w.key),
    [id + '-capture', id + '-refund', id + '-refund'],
  )
  assert.deepEqual(
    f.sim.refunds.map((r) => r.amount),
    [5000],
  )
})

for (const paid of [true, false])
  test('new owner protected, paid=' + paid, async () => {
    const f = await fixture({ paid })
    await f.worker.begin(f.terms)
    const next = await f.replace()
    assert.equal(await f.worker.runOne(), 'compensate')
    assert.equal(await f.worker.runOne(), paid ? 'refunded' : 'released')
    assert.equal((await f.store.claim(next.id)).status, 'held')
    assert.equal(f.sim.writes.length, 1)
  })

test('no financial write outside the retry window', async () => {
  const {
    rows: [{ deadline }],
  } = await pool.query(
    'SELECT floor(extract(epoch from clock_timestamp())*1000)::bigint AS deadline',
  )
  const f = await fixture({ deadline: Number(deadline) })
  await f.worker.begin(f.terms)
  assert.equal(await f.worker.runOne(), 'review')
  assert.equal(f.sim.writes.length, 0)
})

test('mismatched payment binding stops conversion', async () => {
  const f = await fixture()
  await f.worker.begin(f.terms)
  f.sim.intent.metadata.scope = 'different'
  assert.equal(await f.worker.runOne(), 'review')
  assert.equal((await f.store.claim(f.hold.id)).status, 'held')
})

test('rollback after conversion rolls back command, outbox and checkout together', async () => {
  const f = await fixture()
  await f.worker.begin(f.terms)
  const broken = checkout({
    pool,
    scope: f.scope,
    provider: () => f.gateway,
    reserve: (owner, tx) => {
      const api = f.reserve(owner, tx)
      return {
        holds: {
          convert: async (input) => {
            await api.holds.convert(input)
            throw Error('after conversion')
          },
        },
      }
    },
  })
  await assert.rejects(broken.runOne(), /after conversion/)
  assert.equal((await f.store.claim(f.hold.id)).status, 'held')
  assert.equal((await f.attempt()).phase, 'verify')
  const counts = async () =>
    (
      await pool.query(
        `SELECT
    (SELECT count(*)::int FROM reserve_core.commands WHERE scope=$1) AS commands,
    (SELECT count(*)::int FROM reserve_core.events WHERE scope=$1) AS events`,
        [f.scope],
      )
    ).rows[0]
  assert.deepEqual(await counts(), { commands: 1, events: 1 })
  await f.expireLease()
  assert.equal(await f.worker.runOne(), 'collect')
  assert.deepEqual(await counts(), { commands: 2, events: 2 })
})

for (const restricted of [true, false])
  test('definitive decline, notice restriction=' + restricted, async () => {
    const f = await fixture({ cancellationNoticeMinutes: restricted ? 60000 : 0 })
    await f.worker.begin(f.terms)
    assert.equal(await f.worker.runOne(), 'collect')
    f.gateway.capture = async () => 'declined'
    assert.equal(await f.worker.runOne(), restricted ? 'review' : 'compensate')
    if (restricted) assert.equal((await f.history()).at(-1).outcome, 'notice_required')
    else assert.equal(await f.worker.runOne(), 'released')
    assert.equal((await f.store.claim(f.hold.id)).status, restricted ? 'pending' : 'cancelled')
  })

test('processing stops at the retry limit without converting', async () => {
  const f = await fixture()
  f.sim.intent.status = 'processing'
  await f.worker.begin(f.terms)
  for (let i = 0; i < 5; i++) assert.equal(await f.worker.runOne(), 'retry')
  assert.equal(await f.worker.runOne(), 'review')
  assert.equal(await f.worker.runOne(), 'idle')
  assert.equal((await f.store.claim(f.hold.id)).status, 'held')
})

test('two processes race for one paid booking', async () => {
  const f = await fixture({ paid: true })
  await f.worker.begin(f.terms)
  assert.equal(await f.worker.runOne(), 'collect')
  assert.deepEqual((await Promise.all([f.child(), f.child()])).sort(), ['confirmed', 'idle'])
  assert.equal(f.sim.writes.length, 0)
})

test('cancellation wins the race between the booking read and confirmation', async () => {
  const f = await fixture({ paid: true })
  await f.worker.begin(f.terms)
  await f.worker.runOne()
  const racing = checkout({
    pool,
    scope: f.scope,
    delayMs: 0,
    provider: () => f.gateway,
    reserve(owner, tx) {
      const api = f.reserve(owner, tx)
      if (tx) return api
      return {
        bookings: {
          get: async (input) => {
            const current = await api.bookings.get(input)
            await api.bookings.cancel({
              ...input,
              revision: current.revision,
              key: 'concurrent-cancel',
            })
            return current
          },
        },
      }
    },
  })
  assert.equal(await racing.runOne(), 'retry')
  assert.equal(await f.worker.runOne(), 'compensate')
  assert.equal(await f.worker.runOne(), 'refunded')
  assert.equal((await f.store.claim(f.hold.id)).status, 'cancelled')
  assert.equal(f.sim.refunds.length, 1)
})

test('a lost release response is resolved by reading the provider', async () => {
  const f = await fixture()
  await f.worker.begin(f.terms)
  await f.replace()
  assert.equal(await f.worker.runOne(), 'compensate')
  f.sim.loseNext('cancel')
  assert.equal(await f.worker.runOne(), 'retry')
  assert.equal(await f.worker.runOne(), 'released')
  assert.equal(f.sim.writes.length, 1)
})

test('changed booking revision blocks capture', async () => {
  const f = await fixture()
  await f.worker.begin(f.terms)
  await f.worker.runOne()
  await f.api.bookings.reschedule({
    id: f.hold.id,
    revision: (await f.attempt()).booking_revision,
    plan: visits([{ ...stage, startTime: '2032-01-05T12:00:00.000Z' }]),
    key: 'move',
  })
  assert.equal(await f.worker.runOne(), 'review')
  assert.equal((await f.history()).at(-1).outcome, 'booking_changed')
  assert.equal(f.sim.writes.length, 0)
})

test('decline releases authorization without bypassing notice, timeout frees the slot', async () => {
  const f = await fixture({ cancellationNoticeMinutes: 60000, pendingMs: 120000 })
  await f.worker.begin(f.terms)
  assert.equal(await f.child(), 'collect')
  const { id, revision, expiresAt } = await f.store.claim(f.hold.id)
  assert.equal(expiresAt, clock() + 120000)
  f.gateway.capture = async () => 'declined'
  assert.equal(await f.worker.runOne(), 'compensate')
  assert.equal((await f.history()).at(-1).outcome, 'declined_pending_expiry')
  assert.equal(await f.child(), 'released')
  assert.equal(f.sim.intent.status, 'canceled')
  assert.equal((await f.api.bookings.get({ id })).status, 'pending')
  await assert.rejects(f.api.bookings.cancel({ id, revision, key: 'too-late' }), {
    code: 'notice_required',
  })
  const other = f.reserve('other')
  const plan = visits([stage])
  f.setTime(expiresAt - 1)
  assert.equal((await other.availability.evaluate({ plan })).available, false)
  f.setTime(expiresAt)
  const next = await other.holds.create({ key: 'new-owner', plan })
  assert.equal((await f.api.bookings.get({ id })).status, 'expired')
  await assert.rejects(f.api.bookings.confirm({ id, revision, key: 'stale' }), {
    code: 'pending_expired',
  })
  assert.equal((await f.store.claim(next.id)).status, 'held')
})

test('lost capture followed by pending expiry compensates the payment without reclaiming the slot', async () => {
  const f = await fixture({ pendingMs: 1000 })
  await f.worker.begin(f.terms)
  assert.equal(await f.worker.runOne(), 'collect')
  f.sim.loseNext('capture')
  assert.equal(await f.worker.runOne(), 'retry')
  f.setTime(clock() + 1000)
  const next = await f.reserve('other').holds.create({ key: 'other', plan: visits([stage]) })
  assert.equal(await f.child(), 'compensate')
  assert.equal(await f.child(), 'refunded')
  assert.deepEqual(
    f.sim.refunds.map((r) => r.amount),
    [5000],
  )
  assert.equal((await f.store.claim(next.id)).status, 'held')
})

test('two processes accept one paid offer and persist the booking id', async () => {
  const f = await fixture({ offered: true, pendingMs: 120000 })
  const id = await f.worker.begin(f.terms)
  await assert.rejects(f.worker.begin({ ...f.terms, payment: 'pi_other' }), /conflict/)
  const results = await Promise.all([f.child(), f.child()])
  assert.ok(results.includes('collect'))
  for (let i = 0; i < 2 && (await f.attempt()).phase !== 'confirmed'; i++) await f.child()
  const state = await f.buyer.get(f.terms.entryId)
  assert.equal(state.status, 'accepted')
  assert.equal(state.booking.expiresAt, clock() + 120000)
  const job = await f.attempt()
  assert.equal(job.booking_id, state.booking.id)
  assert.equal(job.phase, 'confirmed')
  assert.equal((await f.store.claim(job.booking_id)).status, 'confirmed')
  assert.equal(await f.worker.begin(f.terms), id)
  assert.deepEqual(
    f.sim.writes.map((w) => w.key),
    [id + '-capture'],
  )
  assert.equal((await f.query('SELECT * FROM reserve_core.claims WHERE scope=$1')).length, 1)
  assert.equal(
    (await f.query("SELECT * FROM reserve_waitlist.outbox WHERE scope=$1 AND status='accepted'"))
      .length,
    1,
  )
})

for (const paid of [true, false])
  test('late payment protects next waitlist owner, paid=' + paid, async () => {
    const f = await fixture({ offered: true, paid })
    await f.worker.begin(f.terms)
    const other = f.queue.forOwner('other')
    const second = await other.join({ key: 'second', plan: f.plan })
    f.setTime(f.hold.expiresAt)
    await f.queue.expire({ key: 'tick' })
    const next = await f.queue.match({ key: 'next', plan: f.plan })
    assert.equal(next.entryId, second.entryId)
    assert.equal(await f.child(), 'compensate')
    assert.equal(await f.worker.runOne(), paid ? 'refunded' : 'released')
    assert.equal((await other.get(second.entryId)).status, 'offered')
    assert.equal((await f.attempt()).booking_id, null)
    assert.equal(f.sim.writes.length, 1)
  })

test('expiry exactly at acceptance without a prior queue sweep', async () => {
  const f = await fixture({ offered: true })
  await f.worker.begin(f.terms)
  f.setTime(f.hold.expiresAt)
  assert.equal(await f.worker.runOne(), 'compensate')
  assert.equal((await f.history()).at(-1).outcome, 'offer_expired')
  assert.equal(await f.worker.runOne(), 'released')
})

test('another acceptance is a conflict, not a reason to refund', async () => {
  const f = await fixture({ offered: true, paid: true })
  await f.worker.begin(f.terms)
  await f.buyer.accept({ entryId: f.terms.entryId, revision: f.terms.revision, key: 'external' })
  assert.equal(await f.worker.runOne(), 'review')
  assert.equal(f.sim.writes.length, 0)
})

function notification(f, overrides = {}) {
  const endpoint = { scope: f.scope, account: f.terms.account, pool, secret: 'whsec_fixture' }
  const body = JSON.stringify({
    id: 'evt_fixture',
    object: 'event',
    type: 'payment_intent.succeeded',
    account: endpoint.account,
    livemode: false,
    data: { object: f.sim.intent },
    ...overrides,
  })
  const t = Math.floor(Date.now() / 1000)
  const signature =
    't=' +
    t +
    ',v1=' +
    createHmac('sha256', endpoint.secret)
      .update(t + '.' + body)
      .digest('hex')
  return (raw = body) => receiveStripeEvent(endpoint, raw, signature)
}
const events = (f) =>
  f.query('SELECT * FROM reserve_checkout.inbox WHERE scope=$1 ORDER BY event_id')

test('concurrent signed deliveries wake a delayed checkout once across restart', async () => {
  const f = await fixture({ offered: true, delayMs: 60000 })
  await f.worker.begin(f.terms)
  f.sim.intent.status = 'processing'
  assert.equal(await f.worker.runOne(), 'retry')
  assert.equal(await f.child(), 'idle')
  const send = notification(f)
  const deliveries = await Promise.all(Array.from({ length: 16 }, () => send()))
  assert.equal(deliveries.filter((x) => x === 'stored').length, 1)
  assert.equal(deliveries.filter((x) => x === 'duplicate').length, 15)
  // Even a signed success event cannot replace the authoritative read.
  assert.equal(await f.worker.runOne(), 'retry')
  assert.equal((await f.buyer.get(f.terms.entryId)).status, 'offered')
  assert.equal(await send(), 'duplicate')
  assert.equal(await f.child(), 'idle')
  Object.assign(f.sim.intent, { status: 'succeeded', amount_received: 5000, amount_capturable: 0 })
  await notification(f, { id: 'evt_new' })()
  assert.equal(await f.child(), 'collect')
  assert.equal(await f.child(), 'confirmed')
  assert.deepEqual(
    (await events(f)).map((e) => e.generation),
    [2, 3],
  )
  await notification(f, { id: 'evt_stale', type: 'payment_intent.processing' })()
  assert.equal(await f.child(), 'idle')
  assert.equal((await f.attempt()).phase, 'confirmed')
  assert.equal(f.sim.writes.length, 0)
})

test('invalid signatures, mode, account, scope and conflicting identities', async () => {
  const f = await fixture()
  await assert.rejects(notification(f)('tampered'))
  await assert.rejects(notification(f, { livemode: true })(), /Wrong endpoint/)
  await assert.rejects(notification(f, { account: 'other' })(), /Wrong endpoint/)
  await assert.rejects(
    notification(f, { data: { object: { ...f.sim.intent, metadata: { scope: 'other' } } } })(),
    /Invalid event/,
  )
  assert.equal(await notification(f, { type: 'customer.created' })(), 'ignored')
  assert.equal((await events(f)).length, 0)
  assert.equal(await notification(f)(), 'stored')
  await assert.rejects(
    notification(f, { type: 'payment_intent.processing' })(),
    /identity conflict/,
  )
  const other = await fixture()
  assert.equal(await notification(other)(), 'stored')
  assert.equal((await events(other)).length, 1)
})

test('early notification survives ingestion before checkout creation', async () => {
  const f = await fixture()
  await notification(f)()
  assert.equal(await f.child(), 'idle')
  const id = await f.worker.begin(f.terms)
  assert.equal(await f.child(), 'collect')
  assert.equal((await events(f))[0].attempt, id)
})

test('inbox delivery during a lease survives a delayed result', async () => {
  const f = await fixture({ delayMs: 60000 })
  await f.worker.begin(f.terms)
  f.sim.intent.status = 'processing'
  const read = f.gateway.read
  f.gateway.read = async () => {
    const result = await read()
    assert.equal(await notification(f)(), 'stored')
    assert.equal(await f.child(), 'idle')
    return result
  }
  assert.equal(await f.worker.runOne(), 'retry')
  assert.equal((await events(f))[0].attempt, null)
  f.gateway.read = read
  f.sim.intent.status = 'requires_capture'
  assert.equal(await f.child(), 'collect')
  assert.equal((await events(f))[0].generation, 2)
})

test('offer metadata and revision are checked before accepting', async () => {
  const f = await fixture({ offered: true })
  await assert.rejects(f.worker.begin({ ...f.terms, revision: 1 }), /Invalid offer/)
  await assert.rejects(f.worker.begin({ ...f.terms, owner: 'stranger' }), { code: 'not_found' })
  await f.worker.begin(f.terms)
  f.sim.intent.metadata.entryId = 'different'
  assert.equal(await f.worker.runOne(), 'review')
  assert.equal((await f.buyer.get(f.terms.entryId)).status, 'offered')
  assert.equal(f.sim.writes.length, 0)
})

test('withdrawal before acceptance releases the authorization', async () => {
  const f = await fixture({ offered: true })
  await f.worker.begin(f.terms)
  await f.buyer.leave({ entryId: f.terms.entryId, revision: f.terms.revision, key: 'withdraw' })
  assert.equal(await f.worker.runOne(), 'compensate')
  assert.equal(await f.worker.runOne(), 'released')
  assert.equal((await f.buyer.get(f.terms.entryId)).status, 'withdrawn')
})

const policy = {
  total: 20000,
  deposit: 5000,
  version: 'v1',
  noticeMinutes: 1440,
  lateRefundBps: 2500,
}
async function purchase(options = {}, quote = policy) {
  const f = await fixture({ paid: true, ...options })
  const attempt = await f.worker.begin({ ...f.terms, amount: undefined, policy: quote })
  assert.equal(await f.worker.runOne(), 'collect')
  assert.equal(await f.worker.runOne(), 'confirmed')
  return {
    ...f,
    request: { owner: 'buyer', attempt, key: 'credit', retryUntil: f.terms.retryUntil },
  }
}
test('concurrent partial refunds consume one shared budget, including lost responses', async () => {
  const { request, worker, sim } = await purchase()
  const inputs = ['a', 'b'].map((key) => ({ ...request, key, amount: 3000 }))
  const results = await Promise.allSettled(inputs.map(worker.requestRefund))
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  const index = results.findIndex((r) => r.status === 'fulfilled')
  const accepted = inputs[index]
  assert.equal(await worker.requestRefund(accepted), results[index].value)
  await assert.rejects(worker.requestRefund({ ...accepted, amount: 1 }), /conflict/)
  sim.loseNext('refunds')
  assert.equal(await worker.runRefund(), 'queued')
  await assert.rejects(worker.requestRefund(inputs[1 - index]), /limit/)
  await Promise.all(Array.from({ length: 8 }, () => worker.runRefund()))
  assert.equal(sim.writes.length, 1)
  assert.deepEqual(
    sim.refunds.map((r) => r.amount),
    [3000],
  )
  assert.equal(await worker.runRefund(), 'idle')
})
test('waitlist purchase uses original deposit terms and offsets earlier pending credit', async () => {
  const quote = { ...policy }
  const { request, worker, terms, setTime, sim, api, attempt } = await purchase(
    { offered: true },
    quote,
  )
  quote.lateRefundBps = 10000
  await assert.rejects(worker.begin({ ...terms, policy: quote }), /conflict/)
  await assert.rejects(worker.begin({ ...terms, policy: { ...quote, deposit: 2000 } }), /mismatch/)
  await worker.requestRefund({ ...request, key: 'first', amount: 500 })
  setTime(Date.parse(stage.startTime) - 86400000 + 1)
  await assert.rejects(worker.cancelPurchase({ ...request, owner: 'stranger' }), /Unavailable/)
  const ids = await Promise.all([worker.cancelPurchase(request), worker.cancelPurchase(request)])
  assert.equal(ids[0], ids[1])
  assert.equal((await api.bookings.get({ id: (await attempt()).booking_id })).status, 'cancelled')
  await assert.rejects(worker.requestRefund({ ...request, key: 'later', amount: 1 }), /cancelled/)
  assert.equal(await worker.runRefund(), 'done')
  assert.equal(await worker.runRefund(), 'done')
  assert.deepEqual(
    sim.refunds.map((r) => r.amount),
    [500, 750],
  )
})
test('booking notice overrides financial policy, denial leaves budget untouched', async () => {
  const { worker, request, setTime, api, hold } = await purchase({
    cancellationNoticeMinutes: 2880,
  })
  setTime(Date.parse(stage.startTime) - 86400000)
  await assert.rejects(worker.cancelPurchase(request))
  assert.equal((await api.bookings.get({ id: hold.id })).status, 'confirmed')
  await worker.requestRefund({ ...request, amount: 5000 })
})
test('late non-refundable cancellation creates no operator write', async () => {
  const { request, worker, setTime, sim } = await purchase({}, { ...policy, lateRefundBps: 0 })
  setTime(Date.parse(stage.startTime) - 1000)
  await worker.cancelPurchase(request)
  assert.equal(await worker.runRefund(), 'idle')
  assert.equal(sim.writes.length, 0)
})
test('exact threshold refunds full prepayment, expired key prevents resubmission', async () => {
  const { request, worker, setTime, sim, query } = await purchase(
    {},
    { ...policy, total: 5000, deposit: undefined },
  )
  setTime(Date.parse(stage.startTime) - 86400000)
  await worker.cancelPurchase(request)
  sim.loseNext('refunds')
  assert.equal(await worker.runRefund(), 'queued')
  sim.expireKeys()
  await query(
    'UPDATE reserve_checkout.refunds SET retry_until=now() WHERE attempt IN (SELECT id FROM reserve_checkout.attempts WHERE scope=$1)',
  )
  assert.equal(await worker.runRefund(), 'done')
  assert.equal(sim.writes.length, 1)
  assert.equal(sim.refunds[0].amount, 5000)
})

test('failure after cancel rolls back the booking and allows the same key again', async () => {
  const f = await purchase()
  const broken = checkout({
    pool,
    scope: f.scope,
    reserve: (owner, storage) => {
      const api = f.reserve(owner, storage)
      return {
        bookings: {
          cancel: async (input) => {
            await api.bookings.cancel(input)
            throw Error('after cancellation')
          },
        },
      }
    },
  })
  await assert.rejects(broken.cancelPurchase(f.request), /after cancellation/)
  assert.equal((await f.store.claim(f.hold.id)).status, 'confirmed')
  assert.equal(await f.worker.runRefund(), 'idle')
  await f.worker.cancelPurchase(f.request)
  assert.equal(await f.worker.runRefund(), 'done')
  assert.equal(f.sim.refunds[0].amount, 5000)
})

test('payment mismatch freezes the queue without freeing reserved credit', async () => {
  const { request, worker, sim } = await purchase()
  await worker.requestRefund({ ...request, amount: 3000 })
  await worker.requestRefund({ ...request, key: 'second', amount: 2000 })
  sim.intent.currency = 'eur'
  assert.equal(await worker.runRefund(), 'review')
  sim.intent.currency = 'pln'
  assert.equal(await worker.runRefund(), 'idle')
  await assert.rejects(worker.requestRefund({ ...request, key: 'third', amount: 1 }), /limit/)
  assert.equal(sim.writes.length, 0)
})

const decision = {
  reviewer: 'staff-1',
  reason: 'Support case 42',
  providerId: 're_0',
  amount: 1200,
}
test('external credit requires explicit audited mapping, even for an exact amount', async () => {
  const { request, worker, sim, gateway, query } = await purchase()
  const credit = await worker.requestRefund({ ...request, amount: 1200 })
  await gateway.refund(1200, 'dashboard')
  assert.equal(await worker.runRefund(), 'review')
  const { unmatched } = await worker.inspectCredits(request.attempt)
  assert.equal(unmatched[0].id, 're_0')
  const input = { ...decision, credit, attempt: request.attempt }
  await assert.rejects(worker.resolveCredit({ ...input, reviewer: '' }), /Invalid/)
  await assert.rejects(worker.resolveCredit({ ...input, amount: 1300 }), /Unverified/)
  const results = await Promise.allSettled([
    worker.resolveCredit(input),
    worker.resolveCredit(input),
  ])
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  assert.deepEqual((await worker.inspectCredits(request.attempt)).unmatched, [])
  const log = await query(
    `SELECT d.* FROM reserve_checkout.credit_decisions d JOIN reserve_checkout.refunds r ON r.id=d.credit JOIN reserve_checkout.attempts a ON a.id=r.attempt WHERE a.scope=$1`,
  )
  assert.equal(log.length, 1)
  assert.equal(log[0].reviewer, 'staff-1')
  assert.equal(log[0].evidence.previous, 'inventory_conflict')
  assert.equal(sim.writes.length, 1)
  await worker.cancelPurchase({ ...request, key: 'cancel' })
  assert.equal(await worker.runRefund(), 'done')
  assert.deepEqual(
    sim.refunds.map((r) => r.amount),
    [1200, 3800],
  )
})
test('independent credits on multiple pages count towards the budget', async () => {
  const { request, worker, sim, gateway } = await purchase()
  for (const key of ['first', 'second']) await gateway.refund(1200, key)
  assert.equal((await worker.inspectCredits(request.attempt)).unmatched.length, 2)
  const input = { ...decision, attempt: request.attempt }
  await worker.resolveCredit(input)
  await assert.rejects(worker.resolveCredit(input), /Unverified/)
  await worker.resolveCredit({ ...input, providerId: 're_1' })
  await assert.rejects(worker.requestRefund({ ...request, amount: 2601 }), /limit/)
  await worker.requestRefund({ ...request, amount: 2600 })
  assert.equal(await worker.runRefund(), 'done')
  assert.equal(sim.refunds.length, 3)
  assert.deepEqual((await worker.inspectCredits(request.attempt)).unmatched, [])
})
test('unsettled, foreign or mismatched evidence cannot be linked or resent', async () => {
  const { worker, request, sim, gateway } = await purchase()
  const credit = await worker.requestRefund({ ...request, amount: 1200 })
  await gateway.refund(1200, 'dashboard')
  const r = sim.refunds[0]
  r.status = 'pending'
  assert.equal(await worker.runRefund(), 'review')
  const input = { ...decision, attempt: request.attempt, credit }
  for (const override of [
    { status: 'pending' },
    { payment_intent: 'other' },
    { currency: 'eur' },
    { metadata: { reserve_credit: randomUUID() } },
  ]) {
    sim.refunds[0] = { ...r, status: 'succeeded', ...override }
    await assert.rejects(worker.resolveCredit(input), /Unverified/)
  }
  assert.equal(sim.writes.length, 1)
})
test('missing history blocks further credits, including after a lost response', async () => {
  const { worker, request, sim } = await purchase()
  const id = await worker.requestRefund({ ...request, amount: 1200 })
  sim.loseNext('refunds')
  assert.equal(await worker.runRefund(), 'queued')
  sim.expireKeys()
  assert.equal(await worker.runRefund(), 'done')
  const { local } = await worker.inspectCredits(request.attempt)
  assert.equal(local[0].id, id)
  assert.equal(local[0].provider_id, 're_0')
  assert.equal(local[0].outcome, 'observed')
  sim.refunds.length = 0
  await worker.requestRefund({ ...request, key: 'more', amount: 500 })
  assert.equal(await worker.runRefund(), 'review')
  assert.equal(sim.writes.length, 1)
})

test('expired credit without remote proof stays blocked, even across scopes', async () => {
  const { request, worker, sim } = await purchase()
  const credit = await worker.requestRefund({
    ...request,
    amount: 1200,
    retryUntil: Date.now() - 1,
  })
  assert.equal(await worker.runRefund(), 'review')
  await assert.rejects(
    worker.resolveCredit({ ...decision, attempt: request.attempt, credit }),
    /Unverified/,
  )
  const other = await purchase()
  await assert.rejects(other.worker.inspectCredits(request.attempt), /Unavailable/)
  await assert.rejects(
    other.worker.resolveCredit({ ...decision, attempt: request.attempt, credit }),
    /Unavailable/,
  )
  assert.equal(sim.writes.length, 0)
})

test('split credits reconcile once under contention and preserve every reference', async () => {
  const { request, worker, sim, gateway } = await purchase()
  const credit = await worker.requestRefund({ ...request, amount: 3000 })
  await gateway.refund(1000, 'external-a')
  await gateway.refund(2000, 'external-b')
  assert.equal(await worker.runRefund(), 'review')
  const input = {
    attempt: request.attempt,
    credit,
    reviewer: 'staff',
    reason: 'ticket 23',
    amount: 3000,
    providerIds: ['re_0', 're_1'],
  }
  for (const providerIds of [['re_0'], ['re_0', 're_0'], ['re_0', 'missing'], []])
    await assert.rejects(worker.resolveCredit({ ...input, providerIds }))
  const results = await Promise.allSettled(
    Array.from({ length: 16 }, () => worker.resolveCredit(input)),
  )
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  const { local, unmatched } = await worker.inspectCredits(request.attempt)
  assert.deepEqual(unmatched, [])
  assert.deepEqual(local[0].parts, [
    { id: 're_0', amount: 1000 },
    { id: 're_1', amount: 2000 },
  ])
  await assert.rejects(
    worker.resolveCredit({ ...decision, amount: 1000, attempt: request.attempt }),
    /Unverified/,
  )
  await worker.cancelPurchase({ ...request, key: 'cancel' })
  assert.equal(await worker.runRefund(), 'done')
  assert.deepEqual(
    sim.refunds.map((r) => r.amount),
    [1000, 2000, 2000],
  )
  sim.refunds[0].amount++
  sim.refunds[1].amount--
  assert.equal((await worker.inspectCredits(request.attempt)).unmatched, null)
})
