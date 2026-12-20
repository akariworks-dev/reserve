import { id, requireThat } from '@akariworks/reserve-contracts'
import { createAdmin } from './admin.js'
import { bindOperations } from './execution.js'
import { compile } from './factory.js'
import { outboxManagement } from './outbox.js'
import type { Reserve, ReserveOptions } from './types.js'

export type { QueryWork } from './queryWork.js'
export type { ReserveObservation, ReserveObserver } from './observability.js'
export { createReserveMetrics } from './metrics.js'
export { ConfigurationError } from './configuration.js'
export { PermanentDeliveryError } from './retry.js'
export type { BookingDefinition } from './definitions.js'
export type {
  BookingPolicy,
  TransitionRule,
  TransitionPolicy,
  Constraints,
  CalendarRequirement,
} from './extensions.js'
export { ownerQuota, cancellationWindow, rescheduleWindow, requireCalendar } from './constraints.js'

export type {
  DeliveryState,
  DeliveryJob,
  DeadLetter,
  DrainOptions,
  OutboxReport,
  OutboxHealth,
  OutboxStats,
  Resource,
  Catalog,
  Busy,
  HistoricalClaim,
  CommandRecord,
  ReservationEvent,
  Reader,
  Transaction,
  LockedCatalog,
  Storage,
  EngineOptions,
  CalendarSnapshot,
  Rules,
  RequestContext,
  EventConsumer,
  ReservePlugin,
  ReserveOptions,
  Reserve,
} from './types.js'
export type { Service, Allocation } from './plan.js'
export type { CapacityConflict } from './impact.js'
export type { Claim } from './lifecycle.js'
export type { Schedule } from './utilities/scheduleUtils.js'

export { createEventDispatcher } from './events.js'
export type { CatalogIssue } from './catalogCheck.js'
export { validateCatalog, validateSchedules } from './catalog.js'
export { importClaims } from './import.js'
export { capacityConflicts } from './impact.js'
export { effectiveStatus } from './domain/claimStatus.js'
export * from '@akariworks/reserve-contracts'
export { createReservationEngine } from './factory.js'

type Requests = Pick<Reserve, 'forRequest' | 'forAdmin'>

export function createReserve(config: ReserveOptions): Reserve & {
  /** Bind the host's active transaction. Only valid inside its callback. */
  inTransaction(tx: Pick<ReserveOptions, 'storage'>): Requests
} {
  const { storage, ...options } = config
  const { bind, requests } = compileHost(options)
  return {
    ...bind(storage),
    inTransaction(tx) {
      requireThat(typeof tx?.storage === 'function', 'invalid_storage_factory')
      return requests(scope => {
        const store = tx.storage(scope)
        requireThat(store?.joined === true, 'joined_storage_required', 503)
        return store
      })
    },
  }
}

export function createReserveFactory(config: Omit<ReserveOptions, 'storage'>) {
  return compileHost(config).bind
}

function compileHost(config: Omit<ReserveOptions, 'storage'>) {
  const { request, clock, observe, bindDelivery, catalog, settings } = compile(config)
  function bind(storage: ReserveOptions['storage']): Reserve {
    requireThat(typeof storage === 'function', 'invalid_storage_factory')
    return {
      ...outboxManagement(storage, clock),
      ...bindDelivery?.(storage),
      ...requests(storage),
    }
  }
  function requests(storage: ReserveOptions['storage']): Requests {
    return {
      forRequest(context) {
        const { scope, principal, owner = principal, grants = {}, externalBusy } = context
        requireThat(externalBusy === undefined, 'use_calendar_snapshots')
        id(principal)
        id(owner)
        requireThat(principal === owner || grants.actForOwner === true, 'forbidden', 403)
        const store = storage(id(scope))
        const options = request({ scope, principal, owner, grants }, context)
        return bindOperations(store, options, observe)
      },
      forAdmin({ scope, grants }) {
        requireThat(grants?.manageCatalog === true, 'forbidden', 403)
        return createAdmin(storage(id(scope)), {
          clock,
          offerings: catalog,
          maxFlexibleDuration: settings.maxFlexibleDuration,
        })
      },
    }
  }
  return { bind, requests }
}
