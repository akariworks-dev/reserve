import { auditSchema, creditAudit, compareCredits, validCredit } from './credit-audit.js'
import { randomUUID } from 'node:crypto'
import { withPostgresTransaction } from '@akariworks/reserve-postgres'
import { cancellationTarget } from './policy.js'
import { running, matches } from './recovery.js'

export const refundSchema = `
  CREATE TABLE IF NOT EXISTS reserve_checkout.refunds (
    id uuid PRIMARY KEY, seq bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
    attempt uuid NOT NULL REFERENCES reserve_checkout.attempts,
    request_key text NOT NULL, cancellation boolean NOT NULL,
    amount bigint NOT NULL CHECK (amount >= 0), decision jsonb NOT NULL,
    state text NOT NULL CHECK (state IN ('queued','done','review')),
    retry_until timestamptz NOT NULL, due timestamptz NOT NULL DEFAULT now(),
    lease_until timestamptz, generation integer NOT NULL DEFAULT 0,
    outcome text, UNIQUE(attempt,request_key)
  );
  ${auditSchema}
  CREATE UNIQUE INDEX IF NOT EXISTS checkout_cancellation
    ON reserve_checkout.refunds(attempt) WHERE cancellation;
`

export function refunds({ pool, scope, reserve, provider, leaseMs, delayMs }) {
  // Partial credits are privileged host commands. Never expose them to the buyer.
  async function request({ attempt, owner, key, amount, retryUntil }, cancellation) {
    if (
      typeof key !== 'string' ||
      !key.trim() ||
      !Number.isSafeInteger(retryUntil) ||
      (cancellation ? amount !== undefined : !Number.isSafeInteger(amount) || amount <= 0)
    )
      throw Error('Invalid refund')

    return withPostgresTransaction(pool, async (tx) => {
      const { client } = tx
      const {
        rows: [job],
      } = await client.query(
        `SELECT * FROM reserve_checkout.attempts
        WHERE ${running} AND scope=$1 AND id=$2 AND terms->>'owner'=$3 AND phase='confirmed'
        FOR UPDATE`,
        [scope, attempt, owner],
      )
      if (!job?.terms.policy) throw Error('Unavailable purchase')
      const { rows } = await client.query(
        `SELECT id,request_key,cancellation,amount,retry_until
        FROM reserve_checkout.refunds WHERE attempt=$1`,
        [attempt],
      )
      const prior = rows.find((row) => row.request_key === key)
      if (prior) {
        if (
          prior.cancellation !== cancellation ||
          (!cancellation && Number(prior.amount) !== amount) ||
          prior.retry_until.getTime() !== retryUntil
        )
          throw Error('Refund conflict')
        return prior.id
      }
      if (rows.some((row) => row.cancellation)) throw Error('Purchase cancelled')
      // All states consume the budget, even unknown outcomes and lost responses.
      const reserved = rows.reduce((n, row) => n + Number(row.amount), 0)
      const id = randomUUID()
      const decision = { reserved }
      if (cancellation) {
        const storage = tx.storage(scope)
        const booking = await storage.claim(job.booking_id)
        if (booking?.status !== 'confirmed' || booking.revision !== job.booking_revision)
          throw Error('Booking changed')
        const start = Math.min(...booking.lines.map((line) => Date.parse(line.startTime)))
        const receipt = await reserve(owner, storage).bookings.cancel({
          id: job.booking_id,
          revision: job.booking_revision,
          key: id + '-cancel',
        })
        const {
          rows: [event],
        } = await client.query(
          `SELECT body FROM reserve_core.events
          WHERE scope=$1 AND claim=$2 AND revision=$3`,
          [scope, job.booking_id, receipt.revision],
        )
        const cancelled = event.body.occurredAt
        const target = cancellationTarget(job.terms.policy, start, cancelled)
        Object.assign(decision, { start, cancelled, target })
        amount = Math.max(0, target - reserved)
      }
      if (amount > job.terms.amount - reserved) throw Error('Refund limit')
      await client.query(
        `INSERT INTO reserve_checkout.refunds
        (id,attempt,request_key,cancellation,amount,decision,state,retry_until)
        VALUES ($1,$2,$3,$4,$5,$6,$7,to_timestamp($8::double precision / 1000))`,
        [id, attempt, key, cancellation, amount, decision, amount ? 'queued' : 'done', retryUntil],
      )
      return id
    })
  }

  async function runRefund() {
    // Only the oldest unresolved credit can run. Review blocks later writes.
    const {
      rows: [job],
    } = await pool.query(
      `WITH candidate AS (
      SELECT r.id,a.scope,a.terms FROM reserve_checkout.refunds r
      JOIN reserve_checkout.attempts a ON a.id=r.attempt
      WHERE ${running} AND a.scope=$1 AND a.phase='confirmed' AND r.state='queued'
      AND r.due<=now() AND (r.lease_until IS NULL OR r.lease_until<=now())
      AND NOT EXISTS (SELECT FROM reserve_checkout.refunds old WHERE old.attempt=r.attempt
        AND old.seq<r.seq AND old.state<>'done')
      ORDER BY r.seq LIMIT 1 FOR UPDATE OF r SKIP LOCKED
    ) UPDATE reserve_checkout.refunds r SET generation=generation+1,
      lease_until=clock_timestamp()+$2::int * interval '1 millisecond'
      FROM candidate c WHERE r.id=c.id RETURNING r.*,c.scope,c.terms`,
      [scope, leaseMs],
    )
    if (!job) return 'idle'
    const fence = `${running} AND id=$1 AND generation=$2 AND lease_until>clock_timestamp()`
    const params = [job.id, job.generation]
    let reference = null
    let state = 'review',
      outcome = 'payment_mismatch'
    try {
      const gateway = provider(job.terms.account, job.terms.payment)
      const payment = await gateway.read()
      if (
        matches(job, payment) &&
        payment.status === 'succeeded' &&
        payment.received === job.terms.amount
      ) {
        const remote = await gateway.listCredits()
        const { rows } = await pool.query(
          'SELECT id,amount,state,provider_id,parts FROM reserve_checkout.refunds WHERE attempt=$1',
          [job.attempt],
        )
        const extra = compareCredits(job.terms, rows, remote)
        outcome = 'inventory_conflict'
        const amount = Number(job.amount)
        if (extra?.length === 1 && extra[0].operation === job.id && extra[0].amount === amount) {
          reference = extra[0].id
          state = 'done'
          outcome = 'observed'
        } else if (extra?.length === 0) {
          const {
            rows: [permit],
          } = await pool.query(
            `SELECT retry_until>lease_until AS allowed FROM reserve_checkout.refunds WHERE ${fence}`,
            params,
          )
          if (!permit) return 'stale'
          outcome = 'window_expired'
          if (permit.allowed) {
            const r = await gateway.issueCredit(amount, job.id)
            outcome = 'unresolved'
            if (
              validCredit(job.terms, r) &&
              r.amount === amount &&
              r.operation === job.id &&
              !remote.some((old) => old.id === r.id)
            ) {
              reference = r.id
              state = 'done'
              outcome = 'succeeded'
            }
          }
        }
      }
    } catch {
      outcome = 'unknown'
      if (job.generation < 6) state = 'queued'
    }
    const result = await pool.query(
      `UPDATE reserve_checkout.refunds SET state=$3,outcome=$4,provider_id=$6,
      lease_until=NULL,due=clock_timestamp()+$5::int * interval '1 millisecond'
      WHERE ${fence}`,
      [...params, state, outcome, delayMs, reference],
    )
    return result.rowCount ? state : 'stale'
  }

  return {
    ...creditAudit({ pool, scope, provider }),
    requestRefund: (input) => request(input, false),
    cancelPurchase: (input) => request(input, true),
    runRefund,
  }
}
