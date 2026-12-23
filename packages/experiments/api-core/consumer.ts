import { createReserve, type Host, type RequestContext, type ReserveOptions } from '@akariworks/reserve'
import { withPostgresTransaction } from '@akariworks/reserve-postgres'
import { waitlistOwnerInTransaction, type EntryChange } from '@akariworks/reserve-waitlist'
import type { Pool } from 'pg'

// A trusted host resolves the customer before entering this transaction.
type Customer = Pick<RequestContext, 'scope' | 'principal'>

export function createCheckout(pool: Pool, options: ReserveOptions) {
  const reserve = createReserve(options)
  const { storage, ...settings } = options
  return ({ scope, principal }: Customer, offer: EntryChange) =>
    withPostgresTransaction(pool, async tx => {
      const customer = reserve.inTransaction(tx).forRequest({ scope, principal })
      const queue = waitlistOwnerInTransaction(tx, { scope, owner: principal, reserve: settings })
      const { booking } = await queue.accept(offer)
      return customer.bookings.get({ id: booking.id })
    })
}

// Compile-time checks only.
function checkSurface(reserve: Host, context: RequestContext) {
  // @ts-expect-error the booking API cannot change the catalog
  reserve.forRequest(context).forAdmin
  // @ts-expect-error management has moved under outbox
  reserve.inspectOutbox
  reserve.outbox.inspectOutbox({ scope: context.scope, consumer: 'email' })
  return (joined: ReturnType<typeof reserve.inTransaction>) => {
    // @ts-expect-error the transaction must not run a delivery worker
    joined.outbox
    // @ts-expect-error checkout cannot acquire catalog administration
    joined.forAdmin
    // @ts-expect-error checkout does not expose the database session
    joined.query
  }
}
