import { requireThat } from '@akariworks/reserve-contracts'
import { compileHost } from './bindings.js'
import type { BookingStorage, Reserve, ReserveOptions } from './types.js'

export { ReservationError } from '@akariworks/reserve-contracts'
export { ConfigurationError } from './configuration.js'
export type { BookingDefinition } from './definitions.js'
export type { ReserveObservation, ReserveObserver } from './observability.js'
export type { CalendarSnapshot, RequestContext, ReserveOptions, Settings } from './types.js'

export type Host = Reserve & {
  /** Bind the host's active transaction. Only valid inside its callback. */
  inTransaction(tx: { storage(scope: string): BookingStorage }): Pick<Reserve, 'forRequest'>
}

export function createReserve(config: ReserveOptions): Host {
  const { storage, ...options } = config
  const { bind, booking } = compileHost(options)
  return {
    ...bind(storage),
    inTransaction(tx) {
      requireThat(typeof tx?.storage === 'function', 'invalid_storage_factory')
      function joined(scope: string) {
        const store = tx.storage(scope)
        requireThat(store?.joined === true, 'joined_storage_required', 503)
        return store
      }
      return { forRequest: context => booking(joined, context) }
    },
  }
}
