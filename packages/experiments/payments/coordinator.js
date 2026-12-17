// Private host-side experiment. Each checkout owns one hold and one pre-existing payment.
import { snapshot } from './policy.js'
import { refundSchema, refunds } from './refunds.js'
import { running, recoverySchema, matches } from './recovery.js'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { ReservationError } from '@akariworks/reserve-contracts'
import { waitlistOwnerInTransaction } from '@akariworks/reserve-waitlist'
import { withPostgresTransaction } from '@akariworks/reserve-postgres'

export async function installCheckout(pool) {
  await pool.query(`
    CREATE SCHEMA IF NOT EXISTS reserve_checkout;
    CREATE TABLE IF NOT EXISTS reserve_checkout.attempts (
      id uuid PRIMARY KEY, scope text NOT NULL, terms jsonb NOT NULL,
      phase text NOT NULL DEFAULT 'verify' CHECK (phase IN
        ('verify','collect','compensate','confirmed','released','refunded','review')),
      booking_revision integer, generation integer NOT NULL DEFAULT 0,
      tries integer NOT NULL DEFAULT 0, due timestamptz NOT NULL DEFAULT now(),
      lease_until timestamptz, retry_until timestamptz NOT NULL
    );
    ALTER TABLE reserve_checkout.attempts ADD COLUMN IF NOT EXISTS booking_id text;
    ALTER TABLE reserve_checkout.attempts ADD COLUMN IF NOT EXISTS capture_observed boolean NOT NULL DEFAULT false;
    ${recoverySchema}
    ${refundSchema}
    CREATE UNIQUE INDEX IF NOT EXISTS checkout_offer ON reserve_checkout.attempts
      (scope, (terms->>'entryId'));
    CREATE TABLE IF NOT EXISTS reserve_checkout.inbox (
      account text NOT NULL, event_id text NOT NULL, scope text NOT NULL,
      payment text NOT NULL, kind text NOT NULL, received_at timestamptz NOT NULL DEFAULT now(),
      attempt uuid REFERENCES reserve_checkout.attempts, generation integer,
      PRIMARY KEY (account,event_id)
    );
    CREATE INDEX IF NOT EXISTS checkout_notifications ON reserve_checkout.inbox
      (scope,account,payment) WHERE attempt IS NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS checkout_hold ON reserve_checkout.attempts
      (scope, (terms->>'hold'));
    CREATE UNIQUE INDEX IF NOT EXISTS checkout_payment ON reserve_checkout.attempts
      ((terms->>'account'), (terms->>'payment'));
    CREATE INDEX IF NOT EXISTS checkout_due ON reserve_checkout.attempts (scope,due,id)
      WHERE phase IN ('verify','collect','compensate');
    CREATE TABLE IF NOT EXISTS reserve_checkout.history (
      attempt uuid NOT NULL REFERENCES reserve_checkout.attempts,
      generation integer NOT NULL, phase text NOT NULL, outcome text NOT NULL,
      applied boolean NOT NULL, recorded_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (attempt,generation)
    );
  `)
}

const review = (outcome) => ({ phase: 'review', outcome })
const retry = (outcome) => ({ outcome })
const actionKey = (job, action) => job.id + '-' + action

export function checkout({
  pool,
  scope,
  reserve,
  provider,
  waitlist,
  leaseMs = 30000,
  delayMs = 1000,
}) {
  if (
    !scope ||
    !Number.isSafeInteger(leaseMs) ||
    leaseMs < 1 ||
    !Number.isSafeInteger(delayMs) ||
    delayMs < 0
  )
    throw Error('Invalid worker settings')

  // Only trusted server-side terms are accepted. No browser-supplied payment references.
  async function begin({
    owner,
    hold,
    entryId,
    revision,
    account,
    payment,
    amount,
    currency,
    priceVersion,
    retryUntil,
    policy,
  }) {
    const quote = policy === undefined ? undefined : snapshot(policy)
    if (quote) {
      if (amount === undefined) amount = quote.deposit
      if (amount !== quote.deposit) throw Error('Deposit mismatch')
    }
    const offer = entryId !== undefined
    if (offer && (hold !== undefined || !waitlist)) throw Error('Invalid offer configuration')
    if (
      ![owner, offer ? entryId : hold, account, payment, priceVersion].every(
        (x) => typeof x === 'string' && x.length,
      ) ||
      !Number.isSafeInteger(revision) ||
      revision < 1 ||
      !Number.isSafeInteger(amount) ||
      amount < 1 ||
      typeof currency !== 'string' ||
      !/^[A-Z]{3}$/.test(currency) ||
      !Number.isSafeInteger(retryUntil)
    )
      throw Error('Invalid terms')
    const terms = {
      owner,
      ...(offer ? { entryId } : { hold }),
      revision,
      account,
      payment,
      amount,
      currency,
      priceVersion,
      retryUntil,
      ...(quote && { policy: quote }),
    }
    return withPostgresTransaction(pool, async (tx) => {
      const { client, storage } = tx
      if (!(await client.query(`SELECT ${running} AS active`)).rows[0].active)
        throw Error('Checkout recovery required')
      const result = await client.query(
        `INSERT INTO reserve_checkout.attempts(id,scope,terms,retry_until)
        VALUES ($1,$2,$3,to_timestamp($4::double precision / 1000)) ON CONFLICT DO NOTHING RETURNING id`,
        [randomUUID(), scope, terms, retryUntil],
      )
      if (!result.rowCount) {
        const {
          rows: [old],
        } = await client.query(
          `SELECT id,terms FROM reserve_checkout.attempts
          WHERE scope=$1 AND terms->>($2::text)=$3`,
          [scope, offer ? 'entryId' : 'hold', offer ? entryId : hold],
        )
        if (!isDeepStrictEqual(old?.terms, terms)) throw Error('Checkout conflict')
        return old.id
      }
      if (offer) {
        const entry = await waitlistOwnerInTransaction(tx, { ...waitlist, scope, owner }).get(
          entryId,
        )
        if (entry.status !== 'offered' || entry.revision !== revision) throw Error('Invalid offer')
        return result.rows[0].id
      }
      const claim = await storage(scope).claim(hold)
      if (claim?.actor !== owner || claim.status !== 'held' || claim.revision !== revision)
        throw Error('Invalid hold')
      return result.rows[0].id
    })
  }

  async function take() {
    const { rows } = await pool.query(
      `
      WITH candidate AS (
        SELECT id FROM reserve_checkout.attempts a
        WHERE ${running} AND scope=$1 AND phase IN ('verify','collect','compensate')
          AND (due <= now() OR EXISTS (
            SELECT 1 FROM reserve_checkout.inbox i WHERE i.scope=a.scope
              AND i.account=a.terms->>'account' AND i.payment=a.terms->>'payment' AND i.attempt IS NULL
          )) AND (lease_until IS NULL OR lease_until <= now())
        ORDER BY due,id LIMIT 1 FOR UPDATE SKIP LOCKED
      ), claimed AS (
      UPDATE reserve_checkout.attempts a SET generation=generation+1, tries=tries+1,
        lease_until=now()+$2::int * interval '1 millisecond'
      FROM candidate WHERE a.id=candidate.id RETURNING a.*
      ), notified AS (
        UPDATE reserve_checkout.inbox i SET attempt=c.id,generation=c.generation
        FROM claimed c WHERE i.scope=c.scope AND i.account=c.terms->>'account'
          AND i.payment=c.terms->>'payment' AND i.attempt IS NULL
      ), logged AS (
        INSERT INTO reserve_checkout.history(attempt,generation,phase,outcome,applied)
        SELECT id,generation,phase,'started',false FROM claimed
      ) SELECT * FROM claimed`,
      [scope, leaseMs],
    )
    return rows[0]
  }

  // A new generation fences late results. Preserve evidence even when the lease was reclaimed.
  async function finish(job, decision, command) {
    return withPostgresTransaction(pool, async (tx) => {
      const { client } = tx
      const { rowCount } = await client.query(
        `SELECT id FROM reserve_checkout.attempts
        WHERE ${running} AND scope=$1 AND id=$2 AND generation=$3 AND lease_until > clock_timestamp()
        FOR UPDATE`,
        [scope, job.id, job.generation],
      )
      let next = decision
      if (rowCount) {
        if (command) next = await command(reserve(job.terms.owner, tx.storage(scope)), tx)
        if (!next.phase && job.tries >= 6) next = review(next.outcome)
        await client.query(
          `UPDATE reserve_checkout.attempts SET phase=coalesce($2,phase),
          booking_revision=coalesce($3,booking_revision), booking_id=coalesce($5,booking_id),lease_until=NULL,
          tries=CASE WHEN $2 IS NULL THEN tries ELSE 0 END,
          due=now()+$4::int * interval '1 millisecond' WHERE id=$1`,
          [job.id, next.phase, next.revision, next.phase ? 0 : delayMs, next.bookingId],
        )
      }
      await client.query(
        `UPDATE reserve_checkout.history SET outcome=$3,applied=$4,recorded_at=clock_timestamp()
        WHERE attempt=$1 AND generation=$2`,
        [job.id, job.generation, next.outcome, !!rowCount],
      )
      return rowCount ? (next.phase ?? 'retry') : 'stale'
    })
  }

  async function permitted(job) {
    const { rows } = await pool.query(
      `SELECT retry_until > lease_until AS allowed
      FROM reserve_checkout.attempts WHERE ${running} AND id=$1 AND scope=$2 AND generation=$3
      AND lease_until > clock_timestamp()`,
      [job.id, scope, job.generation],
    )
    return rows[0]?.allowed
  }

  async function decide(job) {
    const t = job.terms
    const gateway = provider(t.account, t.payment)
    const p = await gateway.read()
    if (!matches(job, p)) return review('payment_mismatch')
    if (job.capture_observed && p.status !== 'succeeded') return review('capture_conflict')
    if (p.status === 'processing') return retry('processing')
    if (p.status === 'canceled' && job.phase === 'compensate')
      return { phase: 'released', outcome: 'void_observed' }
    const paid = p.status === 'succeeded' && p.received === t.amount
    const authorized =
      p.status === 'requires_capture' && p.available === t.amount && p.received === 0
    if (!paid && !authorized) return review('unexpected_payment')
    // Require the provider's idempotency window to cover the entire lease.
    if (job.phase === 'verify' && authorized && !(await permitted(job)))
      return review('retry_window_closed')
    if (job.phase === 'verify')
      return {
        outcome: paid ? 'paid' : 'authorized',
        command: async (api, tx) => {
          if (t.entryId) {
            if (!waitlist) return review('missing_waitlist_configuration')
            const queue = waitlistOwnerInTransaction(tx, { ...waitlist, scope, owner: t.owner })
            const state = await queue.get(t.entryId)
            if (['declined', 'withdrawn', 'expired'].includes(state.status))
              return { phase: 'compensate', outcome: state.status }
            if (state.status !== 'offered' || state.revision !== t.revision)
              return review('offer_changed')
            const { booking } = await queue.accept({
              entryId: t.entryId,
              revision: t.revision,
              key: actionKey(job, 'accept'),
            })
            return {
              phase: 'collect',
              bookingId: booking.id,
              revision: booking.revision,
              outcome: 'accepted',
            }
          }
          const booking = await api.holds.convert({
            id: t.hold,
            revision: t.revision,
            key: actionKey(job, 'convert'),
          })
          return {
            phase: 'collect',
            bookingId: booking.id,
            revision: booking.revision,
            outcome: 'converted',
          }
        },
      }
    if (job.phase === 'compensate') {
      if (!(await permitted(job))) return review('retry_window_closed')
      if (paid) {
        const result = await gateway.refund(t.amount, actionKey(job, 'refund'))
        return result === 'succeeded'
          ? { phase: 'refunded', outcome: 'refund_accepted' }
          : review('refund_unresolved')
      }
      const result = await gateway.cancel(actionKey(job, 'void'))
      return result === 'canceled'
        ? { phase: 'released', outcome: 'void_accepted' }
        : retry('void_unresolved')
    }
    const bookingId = job.booking_id ?? t.hold
    const booking = await reserve(t.owner).bookings.get({ id: bookingId })
    if (['cancelled', 'expired'].includes(booking.status))
      return { phase: 'compensate', outcome: booking.status }
    if (booking.status !== 'pending' || booking.revision !== job.booking_revision)
      return review('booking_changed')
    if (authorized) {
      if (!(await permitted(job))) return review('retry_window_closed')
      const result = await gateway.capture(t.amount, actionKey(job, 'capture'))
      // Even a positive response must be verified by a fresh read before confirmation.
      if (result === 'declined')
        return {
          outcome: 'declined',
          command: async (api) => {
            await api.bookings.cancel({
              id: bookingId,
              revision: job.booking_revision,
              key: actionKey(job, 'cancel'),
            })
            return { phase: 'compensate', outcome: 'declined_cancelled' }
          },
        }
      return retry(result === 'succeeded' ? 'capture_accepted' : 'capture_unresolved')
    }
    return {
      outcome: 'paid',
      command: async (api) => {
        const confirmed = await api.bookings.confirm({
          id: bookingId,
          revision: job.booking_revision,
          key: actionKey(job, 'confirm'),
        })
        return { phase: 'confirmed', outcome: 'confirmed', revision: confirmed.revision }
      },
    }
  }

  async function runOne() {
    const job = await take()
    if (!job) return 'idle'
    if (job.tries > 6) return finish(job, review('worker_limit'))
    let next
    try {
      next = await decide(job)
    } catch {
      return finish(job, retry('observation_or_call_failed'))
    }
    try {
      return await finish(job, next, next.command)
    } catch (error) {
      // A joined Reserve command failure aborts the transaction. Record only definitive
      // refusals in a new transaction. Ambiguous commits must be recovered by lease.
      if (!(error instanceof ReservationError) || !next.command) throw error
      if (job.phase === 'verify' && job.terms.entryId && error.code === 'stale_revision')
        return finish(job, retry('offer_changed'))
      if (job.phase === 'verify' && ['hold_mismatch', 'offer_expired'].includes(error.code))
        return finish(job, { phase: 'compensate', outcome: error.code })
      if (next.outcome === 'declined') {
        // The policy still applies. Only compensate if the unchanged pending
        // booking has a persisted deadline and will free its own capacity.
        if (error.code === 'notice_required') {
          const current = await reserve(job.terms.owner).bookings.get({
            id: job.booking_id ?? job.terms.hold,
          })
          if (
            current.status === 'pending' &&
            current.revision === job.booking_revision &&
            current.expiresAt !== null
          )
            return finish(job, { phase: 'compensate', outcome: 'declined_pending_expiry' })
        }
        return finish(job, review(error.code))
      }
      if (
        job.phase === 'collect' &&
        ['stale_revision', 'pending_expired', 'invalid_transition'].includes(error.code)
      )
        return finish(job, retry(error.code))
      return finish(job, review(error.code))
    }
  }
  return { begin, runOne, ...refunds({ pool, scope, reserve, provider, leaseMs, delayMs }) }
}
