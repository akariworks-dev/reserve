import { createReserve, type RequestContext, type ReserveOptions } from './host.ts'
import { withPostgresTransaction } from '@akariworks/reserve-postgres'
import { waitlistOwnerInTransaction, type EntryChange } from '@akariworks/reserve-waitlist'
import type { Pool } from 'pg'

// A trusted host resolves the customer before entering this transaction.
export function checkout(pool: Pool, options: ReserveOptions, { scope, principal }: Pick<RequestContext, 'scope' | 'principal'>, offer: EntryChange) {
  const reserve = createReserve(options)
  const { storage, ...settings } = options
  return withPostgresTransaction(pool, async tx => {
    const customer = reserve.inTransaction(tx).forRequest({ scope, principal })
    const queue = waitlistOwnerInTransaction(tx, { scope, owner: principal, reserve: settings })
    const { booking } = await queue.accept(offer)
    return customer.bookings.get({ id: booking.id })
  })
}

// Compile-time checks only.
function checkSurface(reserve: ReturnType<typeof createReserve>, context: RequestContext) {
  // @ts-expect-error the booking API cannot change the catalog
  reserve.forRequest(context).forAdmin
  // @ts-expect-error management has moved under outbox
  reserve.inspectOutbox
  reserve.outbox.inspectOutbox({ scope: context.scope, consumer: 'email' })
  return (joined: ReturnType<typeof reserve.inTransaction>) => {
    // @ts-expect-error the transaction must not run a delivery worker
    joined.outbox
  }
}
