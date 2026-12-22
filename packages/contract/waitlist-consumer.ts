import type { Pool } from 'pg'
import type { BookingPlan } from '@akariworks/reserve-contracts'
import { withPostgresScope } from '@akariworks/reserve-postgres'
import { createWaitlist, waitlistOwnerInTransaction } from '@akariworks/reserve-waitlist'

export async function example(pool: Pool, plan: BookingPlan, owner: string) {
  const reserve = { settings: { holdMs: 300000, pendingMs: 120000 } }
  const worker = createWaitlist({ pool, scope: 'clinic', reserve })
  const client = worker.forOwner(owner)
  const { entryId } = await client.join({ key: 'join', plan })
  await worker.poll()
  const entry = await client.get(entryId)
  if (entry.status === 'offered') {
    const result = await withPostgresScope(pool, tx =>
      waitlistOwnerInTransaction(tx, { scope: 'clinic', owner, reserve }).accept({
        key: 'accept', entryId, revision: entry.revision,
      }))
    if (result.status !== 'committed') throw result.cause
    return result.value.booking.id
  }
  // @ts-expect-error Worker operations are not part of the customer interface.
  await client.match({ key: 'offer', plan })
}

export function rejectWorkerOptions(pool: Pool) {
  // @ts-expect-error Configure booking delivery on the dispatching host.
  createWaitlist({ pool, scope: 'clinic', reserve: { delivery: { leaseMs: 1000 } } })
}
