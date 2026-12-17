// Private migration probe. Compile once, bind storage at the lifetime of its owner.
import { createReserveFactory, type ReserveOptions } from '@akariworks/reserve'

export { ReservationError, ConfigurationError } from '@akariworks/reserve'
export type { RequestContext, ReserveOptions, ReserveObserver } from '@akariworks/reserve'

export function createReserve({ storage, ...options }: ReserveOptions) {
  const bind = createReserveFactory(options)
  const { forRequest, forAdmin, ...outbox } = bind(storage)
  return {
    forRequest,
    forAdmin,
    outbox,
    inTransaction(tx: Pick<ReserveOptions, 'storage'>) {
      const bound = bind(scope => {
        const store = tx.storage(scope)
        if (!store.joined) throw new TypeError('Expected joined storage')
        return store
      })
      return { forRequest: bound.forRequest, forAdmin: bound.forAdmin }
    },
  }
}
