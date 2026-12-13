import { ReservationError } from '@reserve/engine'
import type { CapacityConflict, BookingPolicy, Catalog, EngineOptions, Schedule, Storage } from '@reserve/engine'
import type { CollectionConfig, Config, Payload, PayloadRequest } from 'payload'
export declare class CatalogCapacityError extends ReservationError {
  constructor(conflicts: CapacityConflict[])
  conflicts: CapacityConflict[]
}
export type Options = { collectionPrefix?: string; layout?: 'indexed' | 'embedded'; serialize?: boolean }
export type Principal = Pick<EngineOptions, 'actor' | 'timezone' | 'allowDurationOverride' |
  'allowOffGrid' | 'allowExpiredReschedule' | 'externalBusy' | 'policies' | 'transitionPolicies'> & { scope: string }
export type Operation = 'availability.search' | 'availability.check' | 'bookings.create' | 'bookings.confirm' |
  'bookings.previewReschedule' | 'bookings.reschedule' | 'bookings.cancel' | 'holds.create' | 'holds.release' | 'holds.convert'
export declare function reservationCollections(options?: Pick<Options, 'collectionPrefix'>): CollectionConfig[]
export declare function createPayloadStorage(payload: Payload, options: Options & { scope: string; req?: PayloadRequest }):
  Storage & {
    syncCatalog(input: Catalog, options?: { onCapacityConflict?: 'reject' | 'preserve' }): Promise<{
      created: number; updated: number; unchanged: number; conflicts?: CapacityConflict[]
    }>
    seed(catalog: Catalog): Promise<void>
    setSchedules(resourceId: string, schedules: Schedule[], revision: number): Promise<number>
  }
export declare function reservationPlugin(options: Options & {
  slotStepMinutes?: number
  transitionPolicies?: EngineOptions['transitionPolicies']
  calendarTimeoutMs?: number
  cancellationNoticeMinutes?: number
  rescheduleNoticeMinutes?: number
  holdMs?: number
  pendingUntil?: EngineOptions['pendingUntil']
  rescheduleStatus?: EngineOptions['rescheduleStatus']
  policies?: readonly BookingPolicy[]
  authorize(req: PayloadRequest, operation: Operation, input: unknown):
    Principal | null | Promise<Principal | null>
}): (config: Config) => Config
