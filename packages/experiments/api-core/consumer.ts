// Compile-time migration check for a server that also joins host transactions.
import { createReserve, type RequestContext, type ReserveOptions } from './host.ts'
import { withPostgresTransaction } from '@akariworks/reserve-postgres'
import type { Pool } from 'pg'

export function checkout(options: ReserveOptions, context: RequestContext, pool: Pool) {
  const reserve = createReserve(options)
  const api = reserve.forRequest(context)
  // @ts-expect-error the booking API cannot change the catalog
  api.forAdmin
  // @ts-expect-error management has moved under outbox
  reserve.inspectOutbox
  reserve.outbox.inspectOutbox({ scope: context.scope, consumer: 'email' })
  return withPostgresTransaction(pool, tx => {
    const joined = reserve.inTransaction(tx)
    // @ts-expect-error the transaction must not run a delivery worker
    joined.outbox
    return joined.forRequest(context).bookings.get({ id: 'existing' })
  })
}
