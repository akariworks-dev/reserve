import type { Reader } from './types.js'

export { checkReplay } from './journal.js'
export { ReservationError } from '@akariworks/reserve-contracts'
export type {
  BookingStorage,
  BookingWriter,
  Storage,
  CreationLine,
  CreationLock,
  CreationWriter,
  DeliveryState,
  DeadLetter,
  OutboxStats,
  DeliveryJob,
  Transaction,
  LockedCatalog,
  Reader,
  OwnerActivity,
  Resource,
  Busy,
  CommandJournal,
  CommandRecord,
  ReservationEvent,
  Catalog,
} from './types.js'
export { effectiveStatus } from './domain/claimStatus.js'
export type { Service, Allocation } from './plan.js'
export { assertClaimState, indexesCapacity, type Claim, type ClaimState } from './domain/claim.js'
export type { Schedule } from './domain/schedule.js'

type Guard = <Args extends unknown[], R>(method: (...args: Args) => Promise<R>) =>
  (...args: Args) => Promise<R>

/** Bind a fresh record of asynchronous methods in place, before installing optional fast paths. */
export function bindStorageMethods<T extends Reader>(methods: T, guard?: Guard): T {
  if (guard) {
    for (const [name, method] of Object.entries(methods)) {
      if (typeof method === 'function') Object.defineProperty(methods, name, { value: guard(method) })
    }
  }
  // An ownerClaims decorator must also control the optimized quota read.
  const { ownerClaims, ownerActivity } = methods
  if (ownerActivity) {
    methods.ownerActivity = function (actor, now) {
      if (this?.ownerClaims && this.ownerClaims !== ownerClaims) return this.ownerClaims(actor, now)
      return ownerActivity.call(this, actor, now)
    }
  }
  return methods
}
