// Disposable logical restore rehearsal. Payment evidence lives outside both databases.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHmac, randomUUID } from 'node:crypto'
import test from 'node:test'
import { Pool } from 'pg'
import { createReserve } from '@akariworks/reserve'
import { createReservationEngine } from '@akariworks/reserve/adapter'
import { createPostgresStorage, installPostgres } from '@akariworks/reserve-postgres'
import { createWaitlist, installWaitlist } from '@akariworks/reserve-waitlist'
import { catalog, clock, stage, visits } from '../../contract/fixtures.js'
import { adapters } from './adapters.js'
import { simulator } from './simulator.js'
import { checkout, installCheckout } from './coordinator.js'
import { receiveStripeEvent } from './inbox.js'
import { reconcileCheckout } from './recovery.js'

const url = new URL(process.env.RESERVE_TEST_PG || 'about:blank')
assert(
  ['postgres:', 'postgresql:'].includes(url.protocol) &&
    url.hostname === '127.0.0.1' &&
    url.pathname === '/reserve_contract' &&
    !url.search &&
    url.username,
  'Set RESERVE_TEST_PG to a disposable local reserve_contract database',
)
const settings = {
  host: url.hostname,
  port: Number(url.port || 5432),
  user: decodeURIComponent(url.username),
  password: decodeURIComponent(url.password),
}
const admin = new Pool({ ...settings, database: 'reserve_contract' })

function pg(tool, args, input) {
  const container = process.env.RESERVE_PG_CONTAINER
  const port = container ? process.env.RESERVE_PG_CONTAINER_PORT || '5432' : settings.port
  const flags = ['-h', settings.host, '-p', String(port), '-U', settings.user, '-w', ...args]
  const options = {
    input,
    env: { PATH: process.env.PATH, PGPASSWORD: settings.password },
    maxBuffer: 32 * 1024 * 1024,
  }
  return container
    ? execFileSync('docker', ['exec', '-i', '-e', 'PGPASSWORD', container, tool, ...flags], options)
    : execFileSync(tool, flags, options)
}

// Only create and remove uniquely named scratch databases for this run.
async function scratch(work) {
  const database = 'checkout_' + randomUUID().replaceAll('-', '')
  await admin.query('CREATE DATABASE ' + database)
  const pool = new Pool({ ...settings, database })
  try {
    return await work(pool, database)
  } finally {
    await pool.end()
    await admin.query('DROP DATABASE ' + database)
  }
}

function bind(pool, f) {
  const storage = createPostgresStorage(pool, { scope: f.scope })
  const reserve = (actor, store = storage) =>
    createReservationEngine({ actor, storage: store, clock })
  const waitlist = { reserve: { clock } }
  return {
    api: reserve('buyer'),
    queue: createWaitlist({ pool, scope: f.scope, ...waitlist }),
    worker: checkout({
      pool,
      scope: f.scope,
      reserve,
      waitlist,
      delayMs: 0,
      provider: () => f.gateway,
    }),
  }
}

async function prepare(pool, { offer = false, compensate = false, expired = false } = {}) {
  const scope = randomUUID()
  const storage = createPostgresStorage(pool, { scope })
  await createReserve({ storage: () => storage, clock })
    .forAdmin({ scope, grants: { manageCatalog: true } })
    .catalog.apply(catalog())
  const f = { scope }
  const { api, queue, worker } = bind(pool, f)
  const plan = visits([stage])
  if (offer) await queue.forOwner('buyer').join({ plan, key: 'join' })
  const target = offer
    ? await queue.match({ plan, key: 'match' })
    : await api.holds.create({ plan, key: 'hold' })
  const ref = offer ? { entryId: target.entryId } : { hold: target.id }
  const account = randomUUID()
  const sim = simulator({
    metadata: { scope, ...ref },
    ...(compensate ? { status: 'succeeded', amount_received: 5000, amount_capturable: 0 } : {}),
  })
  const sdk = adapters.stripe(sim)
  f.gateway = {
    ...sdk,
    read: async () => ({ ...(await sdk.read()), account }),
    capture: (_, key) => sdk.capture(key),
  }
  f.sim = sim
  f.terms = {
    owner: 'buyer',
    ...ref,
    revision: target.revision,
    account,
    payment: sim.intent.id,
    amount: 5000,
    currency: 'PLN',
    priceVersion: 'v1',
    policy: { total: 20000, deposit: 5000, noticeMinutes: 1440, lateRefundBps: 0, version: 'v1' },
    retryUntil: Date.now() + 3600000,
  }
  f.id = await worker.begin(f.terms)
  assert.equal(await worker.runOne(), 'collect')
  const bookingId = offer
    ? (await queue.forOwner('buyer').get(target.entryId)).booking.id
    : target.id
  f.booking = await api.bookings.get({ id: bookingId })
  if (compensate) {
    await api.bookings.cancel({ id: bookingId, revision: f.booking.revision, key: 'cancel' })
    assert.equal(await worker.runOne(), 'compensate')
  }
  if (expired)
    await pool.query(
      "UPDATE reserve_checkout.attempts SET retry_until=now()-interval '1 day' WHERE id=$1",
      [f.id],
    )
  return f
}

function deliver(pool, f, id) {
  const endpoint = { pool, scope: f.scope, account: f.terms.account, secret: 'whsec_restore' }
  const body = JSON.stringify({
    id,
    object: 'event',
    account: endpoint.account,
    livemode: false,
    type: 'payment_intent.succeeded',
    data: { object: f.sim.intent },
  })
  const t = Math.floor(Date.now() / 1000)
  const signature =
    't=' +
    t +
    ',v1=' +
    createHmac('sha256', endpoint.secret)
      .update(t + '.' + body)
      .digest('hex')
  return receiveStripeEvent(endpoint, body, signature)
}

test('reconcile a logical backup before reactivating checkout', async (t) => {
  t.after(() => admin.end())
  await scratch(async (source, sourceName) => {
    await installPostgres(source)
    await installWaitlist(source)
    await installCheckout(source)
    const paid = await prepare(source, { offer: true, expired: true })
    const refund = await prepare(source, { compensate: true })
    const expired = await prepare(source, { expired: true })
    const partial = await prepare(source, { compensate: true })
    const released = await prepare(source)
    const uncertain = await prepare(source)
    const changed = await prepare(source)
    const safe = await prepare(source)
    const regressed = await prepare(source)
    const abandoned = await prepare(source)
    const voided = await prepare(source)
    await bind(source, voided).api.bookings.cancel({
      id: voided.booking.id,
      revision: voided.booking.revision,
      key: 'stop',
    })
    assert.equal(await bind(source, voided).worker.runOne(), 'compensate')
    const credit = await prepare(source)
    const creditWorker = bind(source, credit).worker
    assert.equal(await creditWorker.runOne(), 'retry')
    assert.equal(await creditWorker.runOne(), 'confirmed')
    credit.booking = await bind(source, credit).api.bookings.get({ id: credit.booking.id })
    const request = {
      attempt: credit.id,
      owner: 'buyer',
      key: 'credit',
      amount: 1500,
      retryUntil: credit.terms.retryUntil,
    }
    const firstCredit = await creditWorker.requestRefund(request)
    const secondCredit = await creditWorker.requestRefund({ ...request, key: 'second' })
    const fixtures = [
      credit,
      paid,
      refund,
      expired,
      partial,
      released,
      uncertain,
      changed,
      safe,
      regressed,
      abandoned,
      voided,
    ]
    await source.query(
      "UPDATE reserve_checkout.attempts SET lease_until=now()+interval '1 day' WHERE id=$1",
      [paid.id],
    )
    assert.equal(await deliver(source, refund, 'evt_before'), 'stored')
    // Separate in-memory stand-in for the host's decision log. No reads from
    // either database are used to rebuild this after the simulated incident.
    const hostDecisions = fixtures.map((f) => ({
      attempt: f.id,
      scope: f.scope,
      owner: f.terms.owner,
      account: f.terms.account,
      payment: f.terms.payment,
      phase:
        f === credit
          ? 'confirmed'
          : [refund, partial, voided].includes(f)
            ? 'compensate'
            : 'collect',
      bookingId: f.booking.id,
      revision: f.booking.revision,
      approved: true,
    }))
    const backup = pg('pg_dump', [
      '-Fc',
      '--schema=reserve_core',
      '--schema=reserve_waitlist',
      '--schema=reserve_checkout',
      '--exclude-table-data=reserve_checkout.activation',
      sourceName,
    ])

    // The operator completed these requests AFTER the database snapshot.
    for (const f of [paid, uncertain, regressed]) await f.gateway.capture(5000, f.id + '-capture')
    await refund.gateway.refund(5000, refund.id + '-refund')
    await partial.gateway.refund(1000, partial.id + '-partial')
    // No idempotency cache can mask a duplicate write on recovery.
    for (const f of [paid, refund, partial]) f.sim.expireKeys()
    await released.gateway.cancel(released.id + '-void')
    await voided.gateway.cancel(voided.id + '-void')
    hostDecisions.find((d) => d.attempt === abandoned.id).approved = false
    hostDecisions.find((d) => d.attempt === uncertain.id).revision++
    assert.equal(await deliver(source, paid, 'evt_after'), 'stored')
    const writes = () => fixtures.map((f) => f.sim.writes.length)
    const original = writes()
    const snapshot = async () => ({
      complete: true,
      hostDecisions,
      payments: await Promise.all(
        fixtures.map(async (f) => ({
          ...(await f.gateway.read()),
          refundsComplete: true,
          refunds: f.sim.refunds.map((r) => ({ ...r, currency: r.currency.toUpperCase() })),
          ...(f === changed ? { currency: 'EUR' } : {}),
        })),
      ),
    })
    await scratch(async (pool, database) => {
      pg('pg_restore', ['--single-transaction', '--no-owner', '--no-acl', '-d', database], backup)
      await installCheckout(pool)
      const restored = (f) => bind(pool, f)
      const audit = async () =>
        (await pool.query('SELECT * FROM reserve_checkout.reconciliations')).rows
      await t.test('installation, new checkout and workers cannot bypass recovery', async () => {
        assert.equal((await pool.query('SELECT * FROM reserve_checkout.activation')).rowCount, 0)
        await assert.rejects(restored(safe).worker.begin(safe.terms), /recovery required/)
        assert.equal(await restored(safe).worker.runOne(), 'idle')
        assert.equal(await restored(credit).worker.runRefund(), 'idle')
        await assert.rejects(restored(credit).worker.requestRefund(request), /Unavailable/)
        assert.equal(await deliver(pool, refund, 'evt_before'), 'duplicate')
        assert.equal(await deliver(pool, paid, 'evt_after'), 'stored')
        assert.equal(await deliver(pool, paid, 'evt_after'), 'duplicate')
        assert.deepEqual(writes(), original)
      })
      await t.test(
        'outage, incomplete refund list or missing payment leave the gate closed',
        async () => {
          await assert.rejects(
            reconcileCheckout(pool, async () => {
              throw Error('offline')
            }),
            /offline/,
          )
          await assert.rejects(
            reconcileCheckout(pool, async () => ({ complete: false })),
            /Incomplete/,
          )
          const missingHost = await snapshot()
          delete missingHost.hostDecisions
          await assert.rejects(
            reconcileCheckout(pool, () => missingHost),
            /Missing host decisions/,
          )
          const duplicate = await snapshot()
          duplicate.payments.push(duplicate.payments[0])
          await assert.rejects(
            reconcileCheckout(pool, () => duplicate),
            /Ambiguous payment/,
          )
          const incomplete = await snapshot()
          incomplete.payments[0].refundsComplete = false
          await assert.rejects(
            reconcileCheckout(pool, () => incomplete),
            /Ambiguous/,
          )
          const missing = await snapshot()
          missing.payments.pop()
          await assert.rejects(
            reconcileCheckout(pool, () => missing),
            /Missing payment/,
          )
          const extra = await snapshot()
          extra.payments.push({ ...extra.payments[0], id: 'pi_after_backup' })
          await assert.rejects(
            reconcileCheckout(pool, () => extra),
            /missing from restored/,
          )
          assert.deepEqual(await audit(), [])
          assert.equal(await restored(safe).worker.runOne(), 'idle')
        },
      )
      await t.test('only one concurrent reconciliation activates the database', async () => {
        const results = await Promise.allSettled([
          reconcileCheckout(pool, snapshot),
          reconcileCheckout(pool, snapshot),
        ])
        assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
        assert.match(results.find((r) => r.status === 'rejected').reason.message, /already active/)
        assert.equal((await audit()).length, fixtures.length)
        assert.deepEqual(writes(), original)
      })
      await t.test(
        'a restored credit must be reconciled even without a remote refund',
        async () => {
          const row = (await audit()).find((r) => r.attempt === credit.id)
          assert.equal(row.reason, 'refund_journal')
          assert.equal(row.phase, 'review')
          assert.equal(await restored(credit).worker.runRefund(), 'idle')
          assert.deepEqual(writes(), original)
        },
      )
      await t.test('captured waitlist booking resumes without another capture', async () => {
        const { worker, api, queue } = restored(paid)
        assert.equal(await worker.runOne(), 'confirmed')
        assert.equal((await api.bookings.get({ id: paid.booking.id })).status, 'confirmed')
        assert.equal(
          (await queue.forOwner('buyer').get(paid.terms.entryId)).booking.id,
          paid.booking.id,
        )
        assert.equal(await worker.runOne(), 'idle')
        assert.equal(
          (
            await pool.query(
              "SELECT * FROM reserve_checkout.inbox WHERE attempt=$1 AND event_id='evt_after'",
              [paid.id],
            )
          ).rowCount,
          1,
        )
      })
      await t.test(
        'full refund restored with its reference, partial refund quarantined',
        async () => {
          const row = (await audit()).find((r) => r.attempt === refund.id)
          assert.equal((await audit()).find((r) => r.attempt === voided.id).phase, 'released')
          assert.equal(await restored(voided).worker.runOne(), 'idle')
          assert.equal(row.phase, 'refunded')
          assert.deepEqual(row.evidence.refunds, [
            { id: 're_0', currency: 'PLN', amount: 5000, status: 'succeeded' },
          ])
          assert.equal(await restored(refund).worker.runOne(), 'idle')
          assert.equal(
            (await audit()).find((r) => r.attempt === partial.id).reason,
            'refund_total_mismatch',
          )
        },
      )
      await t.test(
        'expired keys, unverified host decisions and inconsistent evidence cannot charge',
        async () => {
          for (const [f, reason] of [
            [expired, 'retry_window_closed'],
            [changed, 'payment_mismatch'],
            [uncertain, 'host_state_unverified'],
            [abandoned, 'host_state_unverified'],
            [released, 'payment_unresolved'],
            [partial, 'refund_total_mismatch'],
          ]) {
            const row = (await audit()).find((r) => r.attempt === f.id)
            assert.equal(row.reason, reason)
            assert.equal(row.phase, 'review')
            assert.equal(await restored(f).worker.runOne(), 'idle')
          }
          Object.assign(regressed.sim.intent, {
            status: 'requires_capture',
            amount_received: 0,
            amount_capturable: 5000,
          })
          assert.equal(await restored(regressed).worker.runOne(), 'review')
          assert.deepEqual(writes(), original)
        },
      )
      await t.test(
        'verified authorization resumes once, source database stays unchanged',
        async () => {
          const { worker } = restored(safe)
          assert.equal(await worker.runOne(), 'retry')
          assert.equal(await worker.runOne(), 'confirmed')
          assert.equal(await worker.runOne(), 'idle')
          assert.deepEqual(
            safe.sim.writes.map((w) => w.key),
            [safe.id + '-capture'],
          )
          assert.equal(
            (await source.query('SELECT * FROM reserve_checkout.reconciliations')).rowCount,
            0,
          )
          assert.equal(
            (await bind(source, paid).api.bookings.get({ id: paid.booking.id })).status,
            'pending',
          )
        },
      )
      await t.test(
        'manual recovery requires complete, distinct evidence and never writes to provider',
        async () => {
          const { worker } = restored(credit)
          const row = (await audit()).find((r) => r.attempt === credit.id)
          const proof = {
            ...hostDecisions.find((d) => d.attempt === credit.id),
            status: 'confirmed',
            credits: [firstCredit, secondCredit].map((id) => ({
              id,
              amount: 1500,
              cancellation: false,
            })),
          }
          const input = {
            attempt: credit.id,
            generation: row.generation,
            reviewer: 'staff',
            reason: 'incident 17',
            proof,
            links: [
              { credit: firstCredit, providerIds: ['re_0', 're_1'] },
              { credit: secondCredit, providerIds: ['re_2'] },
            ],
          }
          await assert.rejects(worker.reconcilePurchase(input), /Unverified credit/)
          await credit.gateway.refund(1000, 'support-a')
          await credit.gateway.refund(500, 'support-b')
          await credit.gateway.refund(1500, 'support-c')
          credit.sim.expireKeys()
          const before = writes()
          await assert.rejects(
            worker.reconcilePurchase({ ...input, proof: { ...proof, revision: 0 } }),
            /Host state/,
          )
          await assert.rejects(worker.reconcilePurchase({ ...input, generation: 0 }), /Stale/)
          await assert.rejects(
            worker.reconcilePurchase({ ...input, links: input.links.slice(0, 1) }),
            /Incomplete/,
          )
          await assert.rejects(
            worker.reconcilePurchase({
              ...input,
              links: input.links.map((link) => ({ ...link, providerIds: ['re_2'] })),
            }),
            /Inventory conflict/,
          )
          // An audit storage failure must roll back both completed credits.
          await pool.query(
            "ALTER TABLE reserve_checkout.reconciliations ADD CONSTRAINT test_audit_failure CHECK(reason <> 'journal_verified')",
          )
          await assert.rejects(worker.reconcilePurchase(input), /test_audit_failure/)
          await pool.query(
            'ALTER TABLE reserve_checkout.reconciliations DROP CONSTRAINT test_audit_failure',
          )
          assert.equal(
            (
              await pool.query(
                "SELECT * FROM reserve_checkout.refunds WHERE attempt=$1 AND state='queued'",
                [credit.id],
              )
            ).rowCount,
            2,
          )
          assert.equal(await worker.runRefund(), 'idle')
          const results = await Promise.allSettled([
            worker.reconcilePurchase(input),
            worker.reconcilePurchase(input),
          ])
          assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
          assert.deepEqual((await worker.inspectCredits(credit.id)).unmatched, [])
          assert.equal(await worker.runRefund(), 'idle')
          assert.deepEqual(writes(), before)
          const decisions = (await audit()).filter((r) => r.reason === 'journal_verified')
          assert.equal(decisions.length, 1)
          assert.equal(decisions[0].evidence.reviewer, 'staff')
        },
      )
    })
  })
})
