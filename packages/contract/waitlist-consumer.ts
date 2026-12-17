import type { Pool } from 'pg'
import type { BookingPlan } from '@akariworks/reserve'
import { withPostgresTransaction } from '@akariworks/reserve-postgres'
import { createWaitlist, waitlistOwnerInTransaction } from '@akariworks/reserve-waitlist'

export async function example(pool: Pool, plan: BookingPlan, owner: string) {
  const reserve = { rules: { holdMs: 300000, pendingMs: 120000 } }
  const worker = createWaitlist({ pool, scope: 'clinic', reserve })
  const client = worker.forOwner(owner)
  const { entryId } = await client.join({ key: 'join', plan })
  await worker.poll()
  const entry = await client.get(entryId)
  if (entry.status === 'offered') {
    const result = await withPostgresTransaction(pool, tx =>
      waitlistOwnerInTransaction(tx, { scope: 'clinic', owner, reserve }).accept({
        key: 'accept', entryId, revision: entry.revision,
      }))
    return result.booking.id
  }
  // @ts-expect-error Worker operations are not part of the customer interface.
  await client.match({ key: 'offer', plan })
}
