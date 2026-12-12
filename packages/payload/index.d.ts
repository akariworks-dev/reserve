import type { BookingPolicy, Catalog, EngineOptions, Schedule, Storage } from '@reserve/engine'
import type { CollectionConfig, Config, Payload, PayloadRequest } from 'payload'
export type Options = { layout?: 'indexed' | 'embedded'; serialize?: boolean }
export type Principal = { scope: string; actor: string; allowDurationOverride?: boolean; timezone?: string; externalBusy?: EngineOptions['externalBusy'] }
export type Operation = 'availability.search' | 'availability.check' | 'bookings.create' | 'bookings.confirm' |
  'bookings.reschedule' | 'bookings.cancel' | 'holds.create' | 'holds.release' | 'holds.convert'
export declare function reservationCollections(): CollectionConfig[]
export declare function createPayloadStorage(payload: Payload, options: Options & { scope: string; req?: PayloadRequest }):
  Storage & {
    seed(catalog: Catalog): Promise<void>
    setSchedules(resourceId: string, schedules: Schedule[], revision: number): Promise<number>
  }
export declare function reservationPlugin(options: Options & {
  calendarTimeoutMs?: number
  cancellationNoticeMinutes?: number
  holdMs?: number
  pendingUntil?: EngineOptions['pendingUntil']
  rescheduleStatus?: EngineOptions['rescheduleStatus']
  policies?: readonly BookingPolicy[]
  authorize(req: PayloadRequest, operation: Operation, input: unknown):
    Principal | null | Promise<Principal | null>
}): (config: Config) => Config
