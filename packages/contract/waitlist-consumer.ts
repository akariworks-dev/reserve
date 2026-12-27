import type { Pool } from 'pg'
import type { BookingPlan } from '@akariworks/reserve-contracts'
import { withPostgresScope } from '@akariworks/reserve-postgres'
import { createWaitlist, waitlistOwnerInTransaction, type QueueDiagnostic, type StartWindow } from '@akariworks/reserve-waitlist'

export async function example(pool: Pool, plan: BookingPlan, owner: string) {
  const reserve = { settings: { holdMs: 300000, pendingMs: 120000 } }
  const worker = createWaitlist({ pool, scope: 'clinic', reserve,
    context: (_, action) => action === 'match'
      ? { principal: 'matcher', grants: { actForOwner: true } }
      : { timezone: 'UTC' },
  })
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

export async function flexibleStarts(pool: Pool, owner: string, window: StartWindow, from: string, to: string) {
  const worker = createWaitlist({ pool, scope: 'clinic' })
  await worker.forOwner(owner).join({ key: 'flexible', window: { ...window, additionalRanges: [{ from, to }] } })
  const page = await worker.poll({ diagnostics: true })
  return page.diagnostics?.map((row: QueueDiagnostic) => [row.queue, row.outcome, row.headAgeMs])
}

export async function chooseRoom(pool: Pool, owner: string, from: string, to: string) {
  const worker = createWaitlist({ pool, scope: 'clinic' })
  const window = { serviceId: 'visit', from, to, resourceSets: [['staff', 'room-a'], ['staff', 'room-b']] }
  const entry = await worker.forOwner(owner).join({ key: 'team', window })
  return entry.window?.resourceSets
}

export function rejectWorkerOptions(pool: Pool) {
  // @ts-expect-error A distinct executor needs an explicit verified grant.
  createWaitlist({ pool, scope: 'clinic', context: () => ({ principal: 'worker' }) })
  const range = { from: '2032-01-05T09:00Z', to: '2032-01-05T10:00Z', serviceId: 'visit' }
  // @ts-expect-error Choose either individual resources or complete sets.
  const both: StartWindow = { ...range, resourceIds: ['staff'], resourceSets: [['staff', 'room']] }
  // @ts-expect-error A start window must specify resource choices.
  const neither: StartWindow = range
  // @ts-expect-error Configure booking delivery on the dispatching host.
  createWaitlist({ pool, scope: 'clinic', reserve: { delivery: { leaseMs: 1000 } } })
}
