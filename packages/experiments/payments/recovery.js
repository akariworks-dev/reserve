import { withPostgresTransaction } from '@akariworks/reserve-postgres'

// Logical dumps must exclude the contents of this table. The name and OID
// additionally catch ordinary restores to a different database on one cluster.
export const running = `EXISTS (SELECT 1 FROM reserve_checkout.activation
  WHERE db_name=current_database() AND db_oid=(SELECT oid FROM pg_database WHERE datname=current_database()))`

export const recoverySchema = `
  DO $setup$
  BEGIN
    IF to_regclass('reserve_checkout.activation') IS NULL THEN
      CREATE TABLE reserve_checkout.activation (
        singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
        db_name text NOT NULL, db_oid oid NOT NULL
      );
      IF NOT EXISTS (SELECT FROM reserve_checkout.attempts) THEN
        INSERT INTO reserve_checkout.activation(db_name,db_oid)
          SELECT datname,oid FROM pg_database WHERE datname=current_database();
      END IF;
    END IF;
  END $setup$;
  CREATE TABLE IF NOT EXISTS reserve_checkout.reconciliations (
    attempt uuid NOT NULL REFERENCES reserve_checkout.attempts, generation integer NOT NULL,
    previous_phase text NOT NULL, phase text NOT NULL, reason text NOT NULL,
    evidence jsonb NOT NULL, recorded_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (attempt,generation)
  );`

export function matches(job, p) {
  const t = job.terms
  return (
    p.account === t.account &&
    p.id === t.payment &&
    p.scope === job.scope &&
    p.hold === t.hold &&
    p.entryId === t.entryId &&
    p.amount === t.amount &&
    p.currency === t.currency
  )
}

const key = (account, id) => JSON.stringify([account, id])

function inspect(job, p) {
  const { phase, terms: t } = job
  const review = (reason) => ({ phase: 'review', reason })
  if (!matches(job, p)) return review('payment_mismatch')
  if (phase === 'review') return review('prior_review')
  const paid = p.status === 'succeeded' && p.received === t.amount
  if (p.refunds.length) {
    const ids = new Set()
    let total = 0
    for (const r of p.refunds) {
      if (
        !paid ||
        r.payment_intent !== p.id ||
        r.currency !== p.currency ||
        !r.id ||
        ids.has(r.id) ||
        !Number.isSafeInteger(r.amount) ||
        r.amount <= 0 ||
        r.status !== 'succeeded'
      )
        return review('refund_unresolved')
      ids.add(r.id)
      total += r.amount
    }
    if (total !== t.amount) return review('refund_total_mismatch')
    if (!['compensate', 'refunded'].includes(phase)) return review('refund_booking_conflict')
    return { phase: 'refunded', reason: 'full_refund_observed' }
  }
  if (p.status === 'canceled' && p.received === 0 && ['compensate', 'released'].includes(phase))
    return { phase: 'released', reason: 'release_observed' }
  if (phase === 'confirmed' && paid) return { phase, reason: 'confirmed_payment_observed' }
  if (!['verify', 'collect', 'compensate'].includes(phase)) return review('terminal_conflict')
  if (!paid && !(p.status === 'requires_capture' && p.available === t.amount && p.received === 0))
    return review('payment_unresolved')
  if (!job.in_window && (!paid || phase === 'compensate')) return review('retry_window_closed')
  return { phase, reason: paid ? 'capture_observed' : 'authorization_observed' }
}

// Run against a fenced, isolated restore. The host supplies a complete snapshot
// from outside the backup, including refunds and independent booking decisions.
export async function reconcileCheckout(pool, loadSnapshot) {
  const {
    rows: [state],
  } = await pool.query(`SELECT ${running} AS active`)
  if (state.active) throw Error('Checkout already active')
  const snapshot = await loadSnapshot()
  if (snapshot?.complete !== true || !Array.isArray(snapshot.payments))
    throw Error('Incomplete payment inventory')
  // The host checks a separate durable record of booking decisions. A payment
  // identifier alone cannot tell us whether the owner still wants the booking.
  if (!Array.isArray(snapshot.hostDecisions)) throw Error('Missing host decisions')
  const host = new Map()
  for (const decision of snapshot.hostDecisions) {
    if (host.has(decision.attempt)) throw Error('Ambiguous host decision')
    host.set(decision.attempt, decision)
  }
  const inventory = new Map()
  for (const p of snapshot.payments) {
    const id = key(p.account, p.id)
    if (inventory.has(id) || !Array.isArray(p.refunds) || p.refundsComplete !== true)
      throw Error('Ambiguous payment inventory')
    inventory.set(id, p)
  }

  return withPostgresTransaction(pool, async ({ client }) => {
    await client.query('LOCK TABLE reserve_checkout.activation IN EXCLUSIVE MODE')
    if ((await client.query(`SELECT ${running} AS active`)).rows[0].active)
      throw Error('Checkout already active')
    const { rows } = await client.query(`SELECT *,retry_until>clock_timestamp() AS in_window
      FROM reserve_checkout.attempts ORDER BY id FOR UPDATE`)
    const report = []
    for (const job of rows) {
      const id = key(job.terms.account, job.terms.payment)
      const p = inventory.get(id)
      if (!p) throw Error('Missing payment in inventory')
      inventory.delete(id)
      const journal = await client.query(
        'SELECT 1 FROM reserve_checkout.refunds WHERE attempt=$1 LIMIT 1',
        [job.id],
      )
      const decision = journal.rowCount
        ? { phase: 'review', reason: 'refund_journal' }
        : inspect(job, p)
      // A PSP cannot attest that a booking was not cancelled after the dump.
      const proof = host.get(job.id)
      host.delete(job.id)
      if (
        decision.phase !== 'review' &&
        (proof?.approved !== true ||
          proof.scope !== job.scope ||
          proof.owner !== job.terms.owner ||
          proof.account !== job.terms.account ||
          proof.payment !== job.terms.payment ||
          proof.phase !== job.phase ||
          proof.bookingId !== (job.booking_id ?? null) ||
          proof.revision !== job.booking_revision)
      )
        Object.assign(decision, { phase: 'review', reason: 'host_state_unverified' })
      const evidence = {
        amount: p.amount,
        currency: p.currency,
        status: p.status,
        received: p.received,
        refunds: p.refunds.map(({ id, amount, currency, status }) => ({
          id,
          amount,
          currency,
          status,
        })),
      }
      await client.query(
        `INSERT INTO reserve_checkout.reconciliations
        (attempt,generation,previous_phase,phase,reason,evidence) VALUES($1,$2,$3,$4,$5,$6)`,
        [job.id, job.generation + 1, job.phase, decision.phase, decision.reason, evidence],
      )
      await client.query(
        `UPDATE reserve_checkout.attempts SET generation=generation+1,
        lease_until=NULL,due=now(),phase=$2,
        capture_observed=capture_observed OR $3 WHERE id=$1`,
        [job.id, decision.phase, p.status === 'succeeded'],
      )
      report.push({ id: job.id, ...decision })
    }
    if (inventory.size) throw Error('Payment missing from restored database')
    if (host.size) throw Error('Host decision missing from restored database')
    await client.query(`INSERT INTO reserve_checkout.activation(db_name,db_oid)
      SELECT datname,oid FROM pg_database WHERE datname=current_database()
      ON CONFLICT(singleton) DO UPDATE SET db_name=excluded.db_name,db_oid=excluded.db_oid`)
    return report
  })
}
