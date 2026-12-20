// Private migration probe. Compile once, bind storage at the lifetime of its owner.
import { createReserveFactory, type Reserve, type ReserveOptions } from '@akariworks/reserve'

export { ReservationError, ConfigurationError } from '@akariworks/reserve'
export type { RequestContext, ReserveOptions, ReserveObserver } from '@akariworks/reserve'

type Binding = Pick<ReserveOptions, 'storage'>
type Requests = Pick<Reserve, 'forRequest' | 'forAdmin'>
export type Host = Requests & {
  outbox: Pick<Reserve, 'inspectOutbox' | 'listDeadLetters' | 'resumeDelivery' | 'drainOutbox' | 'dispatch'>
  inTransaction(tx: Binding): Requests
}

export function createReserve({ storage, ...options }: ReserveOptions): Host {
  const bind = createReserveFactory(options)
  const { forRequest, forAdmin, ...outbox } = bind(storage)
  return {
    forRequest,
    forAdmin,
    outbox,
    inTransaction(tx) {
      const bound = bind(scope => {
        const store = tx.storage(scope)
        if (!store.joined) throw new TypeError('Expected joined storage')
        return store
      })
      return { forRequest: bound.forRequest, forAdmin: bound.forAdmin }
    },
  }
}
