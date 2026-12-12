import type { BookingPolicy, Catalog, Storage } from '@reserve/engine'
import type { CollectionConfig, Config, Payload, PayloadRequest } from 'payload'
export type Options = { layout?: 'indexed' | 'embedded'; serialize?: boolean }
export type Principal = { scope: string; actor: string; timezone?: string }
export type Operation = 'availability.search' | 'bookings.create' | 'bookings.confirm' |
  'bookings.reschedule' | 'bookings.cancel' | 'holds.create' | 'holds.release' | 'holds.convert'
export declare function reservationCollections(): CollectionConfig[]
export declare function createPayloadStorage(payload: Payload, options: Options & { scope: string }):
  Storage & { seed(catalog: Catalog): Promise<void> }
export declare function reservationPlugin(options: Options & {
  policies?: readonly BookingPolicy[]
  authorize(req: PayloadRequest, operation: Operation, input: unknown):
    Principal | null | Promise<Principal | null>
}): (config: Config) => Config
