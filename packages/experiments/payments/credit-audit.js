import { randomUUID } from 'node:crypto'
import { withPostgresTransaction } from '@akariworks/reserve-postgres'
import { matches, running } from './recovery.js'

export const auditSchema = `
  ALTER TABLE reserve_checkout.refunds ADD COLUMN IF NOT EXISTS provider_id text;
  ALTER TABLE reserve_checkout.refunds ADD COLUMN IF NOT EXISTS parts jsonb;
  CREATE UNIQUE INDEX IF NOT EXISTS checkout_credit_reference
    ON reserve_checkout.refunds(attempt,provider_id);
  CREATE TABLE IF NOT EXISTS reserve_checkout.credit_decisions (
    credit uuid PRIMARY KEY REFERENCES reserve_checkout.refunds,
    reviewer text NOT NULL, reason text NOT NULL, evidence jsonb NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
  );
`

export function validCredit(t, r) {
  return (
    typeof r?.id === 'string' &&
    !!r.id.trim() &&
    r.payment === t.payment &&
    r.currency === t.currency &&
    r.status === 'succeeded' &&
    Number.isSafeInteger(r.amount) &&
    r.amount > 0 &&
    r.amount <= t.amount
  )
}

// A missing, changed or duplicated reference makes the entire inventory unsafe.
export function compareCredits(terms, local, remote) {
  if (!Array.isArray(remote)) return null
  const remaining = new Map()
  let total = 0
  for (const r of remote) {
    if (!validCredit(terms, r) || remaining.has(r.id) || (total += r.amount) > terms.amount)
      return null
    remaining.set(r.id, r)
  }
  for (const row of local) {
    if (row.state !== 'done' || !Number(row.amount)) continue
    const parts = row.parts ?? [{ id: row.provider_id, amount: Number(row.amount) }]
    if (!Array.isArray(parts) || !parts.length) return null
    let sum = 0
    for (const part of parts) {
      const r = remaining.get(part.id)
      if (!r || r.amount !== part.amount || (r.operation !== undefined && r.operation !== row.id))
        return null
      sum += r.amount
      remaining.delete(part.id)
    }
    if (sum !== Number(row.amount)) return null
  }
  return [...remaining.values()]
}

function selectParts(unmatched, ids, amount, credit) {
  if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length)
    throw Error('Invalid decision')
  const parts = ids.map((id) => {
    const r = unmatched?.find((item) => item.id === id)
    if (!r || (r.operation !== undefined && r.operation !== credit))
      throw Error('Unverified credit')
    return { id, amount: r.amount }
  })
  if (parts.reduce((n, r) => n + r.amount, 0) !== amount) throw Error('Unverified credit')
  return parts
}

function checkReviewer(reviewer, reason) {
  if (![reviewer, reason].every((v) => typeof v === 'string' && v.trim()))
    throw Error('Invalid decision')
}

export function creditAudit({ pool, scope, provider }) {
  async function load(attempt, phase = 'confirmed') {
    const {
      rows: [job],
    } = await pool.query(
      `SELECT scope,terms FROM reserve_checkout.attempts
      WHERE ${running} AND scope=$1 AND id=$2 AND phase=$3`,
      [scope, attempt, phase],
    )
    if (!job?.terms.policy) throw Error('Unavailable purchase')
    const gateway = provider(job.terms.account, job.terms.payment)
    const p = await gateway.read()
    if (!matches(job, p) || p.status !== 'succeeded' || p.received !== job.terms.amount)
      throw Error('Payment mismatch')
    return { terms: job.terms, remote: await gateway.listCredits() }
  }

  async function inspectCredits(attempt) {
    const { terms, remote } = await load(attempt)
    const { rows } = await pool.query(
      'SELECT id,state,amount,provider_id,parts,outcome FROM reserve_checkout.refunds WHERE attempt=$1 ORDER BY seq',
      [attempt],
    )
    const unknown = compareCredits(terms, rows, remote)
    return {
      local: rows,
      unmatched:
        unknown?.map(({ id, amount, operation }) => ({
          id,
          amount,
          operation,
        })) ?? null,
    }
  }

  // Trusted host only. Link one reviewed operation or record an independent credit.
  // Never send money, reopen a closed checkout or infer intent from amount alone.
  async function resolveCredit({
    attempt,
    credit,
    providerId,
    providerIds,
    amount,
    reviewer,
    reason,
  }) {
    checkReviewer(reviewer, reason)
    const ids = providerIds ?? [providerId]
    if (
      (providerIds !== undefined && (providerId !== undefined || credit === undefined)) ||
      !Array.isArray(ids) ||
      !ids.every((v) => typeof v === 'string' && v.trim()) ||
      !Number.isSafeInteger(amount) ||
      amount < 1 ||
      (credit !== undefined && (typeof credit !== 'string' || !credit))
    )
      throw Error('Invalid decision')
    const { terms, remote } = await load(attempt)
    return withPostgresTransaction(pool, async ({ client }) => {
      const lock = await client.query(
        `SELECT id FROM reserve_checkout.attempts WHERE ${running}
        AND scope=$1 AND id=$2 AND phase='confirmed' FOR UPDATE`,
        [scope, attempt],
      )
      if (!lock.rowCount) throw Error('Unavailable purchase')
      const { rows } = await client.query(
        'SELECT * FROM reserve_checkout.refunds WHERE attempt=$1 ORDER BY seq FOR UPDATE',
        [attempt],
      )
      const unmatched = compareCredits(terms, rows, remote)
      const parts = selectParts(unmatched, ids, amount, credit)
      const head = rows.find((row) => row.state !== 'done')
      const id = credit ?? randomUUID()
      if (credit !== undefined) {
        if (head?.id !== credit || head.state !== 'review' || Number(head.amount) !== amount)
          throw Error('Review required')
        await client.query(
          "UPDATE reserve_checkout.refunds SET state='done',provider_id=$2,parts=$3,outcome='linked' WHERE id=$1",
          [id, parts.length === 1 ? parts[0].id : null, JSON.stringify(parts)],
        )
      } else {
        if (
          head ||
          rows.some((row) => row.cancellation) ||
          rows.reduce((n, row) => n + Number(row.amount), amount) > terms.amount
        )
          throw Error('Import blocked')
        await client.query(
          `INSERT INTO reserve_checkout.refunds
          (id,attempt,request_key,cancellation,amount,decision,state,retry_until,provider_id,outcome)
          VALUES ($1,$2,$3,false,$4,'{}','done',now(),$5,'external')`,
          [id, attempt, 'external:' + id, amount, providerId],
        )
      }
      await client.query(
        `INSERT INTO reserve_checkout.credit_decisions(credit,reviewer,reason,evidence)
        VALUES ($1,$2,$3,$4)`,
        [
          id,
          reviewer,
          reason,
          {
            providerId,
            parts,
            amount,
            currency: terms.currency,
            payment: terms.payment,
            previous: credit ? head.outcome : null,
          },
        ],
      )
      return id
    })
  }
  // Resolves only a restored, previously confirmed purchase with a refund journal.
  // Never requeue a write on the basis of missing provider evidence.
  async function reconcilePurchase({ attempt, generation, reviewer, reason, proof, links = [] }) {
    checkReviewer(reviewer, reason)
    if (
      !Number.isSafeInteger(generation) ||
      !Array.isArray(links) ||
      !Array.isArray(proof?.credits)
    )
      throw Error('Invalid decision')
    const { terms, remote } = await load(attempt, 'review')
    return withPostgresTransaction(pool, async ({ client }) => {
      const {
        rows: [job],
      } = await client.query(
        `SELECT a.* FROM reserve_checkout.attempts a
        JOIN reserve_checkout.reconciliations r ON r.attempt=a.id AND r.generation=a.generation
        WHERE ${running} AND a.scope=$1 AND a.id=$2 AND a.phase='review' AND a.generation=$3
        AND r.previous_phase='confirmed' AND r.reason='refund_journal' FOR UPDATE OF a`,
        [scope, attempt, generation],
      )
      if (!job) throw Error('Stale recovery')
      const { rows } = await client.query(
        'SELECT * FROM reserve_checkout.refunds WHERE attempt=$1 ORDER BY seq FOR UPDATE',
        [attempt],
      )
      const {
        rows: [booking],
      } = await client.query(
        'SELECT body FROM reserve_core.claims WHERE scope=$1 AND ref=$2 FOR UPDATE',
        [scope, job.booking_id],
      )
      const cancelled = rows.some((row) => row.cancellation)
      if (
        !rows.length ||
        proof.approved !== true ||
        proof.attempt !== attempt ||
        proof.phase !== 'confirmed' ||
        proof.scope !== scope ||
        proof.account !== terms.account ||
        proof.payment !== terms.payment ||
        proof.owner !== terms.owner ||
        proof.bookingId !== job.booking_id ||
        booking?.body.actor !== terms.owner ||
        booking.body.status !== (cancelled ? 'cancelled' : 'confirmed') ||
        proof.status !== booking.body.status ||
        proof.revision !== booking.body.revision ||
        proof.revision !== job.booking_revision + Number(cancelled) ||
        proof.credits.length !== rows.length ||
        rows.some(
          (row) =>
            !proof.credits.some(
              (c) =>
                c.id === row.id &&
                c.amount === Number(row.amount) &&
                c.cancellation === row.cancellation,
            ),
        )
      )
        throw Error('Host state unverified')
      const open = rows.filter((row) => row.state !== 'done')
      if (open.length !== links.length) throw Error('Incomplete mapping')
      const unmatched = compareCredits(terms, rows, remote)
      for (const row of open) {
        const link = links.find((item) => item.credit === row.id)
        const parts = selectParts(unmatched, link?.providerIds, Number(row.amount), row.id)
        row.parts = parts
        row.state = 'done'
        row.provider_id = parts.length === 1 ? parts[0].id : null
      }
      // Check the complete proposed journal again, including cross-credit duplicates.
      if (compareCredits(terms, rows, remote)?.length !== 0) throw Error('Inventory conflict')
      for (const row of open) {
        await client.query(
          `UPDATE reserve_checkout.refunds SET state='done',parts=$2,provider_id=$3,
          outcome='restored',lease_until=NULL,generation=generation+1 WHERE id=$1`,
          [row.id, JSON.stringify(row.parts), row.provider_id],
        )
      }
      await client.query(
        `INSERT INTO reserve_checkout.reconciliations
        (attempt,generation,previous_phase,phase,reason,evidence)
        VALUES($1,$2,'review','confirmed','journal_verified',$3)`,
        [
          attempt,
          generation + 1,
          {
            reviewer,
            reason,
            revision: proof.revision,
            status: proof.status,
            credits: rows.map((r) => ({
              id: r.id,
              amount: Number(r.amount),
              parts: r.parts,
              providerId: r.provider_id,
            })),
          },
        ],
      )
      await client.query(
        "UPDATE reserve_checkout.attempts SET phase='confirmed',generation=generation+1 WHERE id=$1",
        [attempt],
      )
      return 'confirmed'
    })
  }
  return { inspectCredits, resolveCredit, reconcilePurchase }
}
