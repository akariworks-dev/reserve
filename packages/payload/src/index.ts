import type { Catalog, Schedule, Storage } from '@akariworks/reserve/storage'
import type { RequestContext } from '@akariworks/reserve'
import type { Admin } from '@akariworks/reserve/admin'
import type { Operation } from '@akariworks/reserve-contracts'
import type { Config, Payload, PayloadRequest } from 'payload'
import { configureBooking, type BookingRoutes } from './booking.js'
import { reservationCollections } from './collections.js'
import type { PayloadTransactionEvent } from './owned.js'
export type { PayloadTransactionEvent } from './owned.js'
import { createPayloadStorage as createStorage } from './storage.js'

export { CatalogCapacityError } from '@akariworks/reserve/admin'
export type { Operation } from '@akariworks/reserve-contracts'
export type Principal = RequestContext
export type Options = {
  collectionPrefix?: string
  layout?: 'indexed' | 'embedded'
  serialize?: boolean
  onTransaction?: (event: PayloadTransactionEvent) => void
}
export { reservationCollections }

export function createPayloadStorage(payload: Payload, options: Options & { scope: string; req?: PayloadRequest }):
  Storage & {
    syncCatalog: Admin['catalog']['apply']
    seed(catalog: Catalog): Promise<void>
    setSchedules(resourceId: string, schedules: Schedule[], revision: number): Promise<number>
  } {
  return createStorage(payload, options)
}

export function reservationPlugin(options: BookingRoutes): (config: Config) => Config {
  return configureBooking(options).base
}
