import type { Catalog, Schedule, Storage } from '@akariworks/reserve/storage'
import type { EngineOptions, RequestContext, ReserveOptions, Rules } from '@akariworks/reserve'
import type { Admin } from '@akariworks/reserve/admin'
import type { Operation } from '@akariworks/reserve-contracts'
import type { CollectionConfig, Config, Payload, PayloadRequest } from 'payload'
export { CatalogCapacityError } from '@akariworks/reserve/admin'
export type { Operation } from '@akariworks/reserve-contracts'
export type Principal = RequestContext
export type Options = { collectionPrefix?: string; layout?: 'indexed' | 'embedded'; serialize?: boolean }
export declare function reservationCollections(options?: Pick<Options, 'collectionPrefix'>): CollectionConfig[]
export declare function createPayloadStorage(payload: Payload, options: Options & { scope: string; req?: PayloadRequest }):
  Storage & {
    syncCatalog: Admin['catalog']['apply']
    seed(catalog: Catalog): Promise<void>
    setSchedules(resourceId: string, schedules: Schedule[], revision: number): Promise<number>
  }
export declare function reservationPlugin(options: Options & Rules & Pick<ReserveOptions, 'plugins' | 'definitions' | 'outbox' | 'observe'> & Pick<EngineOptions, 'policies' | 'transitionPolicies'> & {
  authorize(req: PayloadRequest, operation: Operation, input: unknown):
    Principal | null | Promise<Principal | null>
}): (config: Config) => Config
