import type { Catalog, EngineOptions, RequestContext, ReserveOptions, Rules, Schedule, Storage } from '@reserve/engine'
import type { Admin } from '@reserve/engine/admin'
import type { Operation } from '@reserve/contracts'
import type { CollectionConfig, Config, Payload, PayloadRequest } from 'payload'
export { CatalogCapacityError } from '@reserve/engine/admin'
export type { Operation } from '@reserve/contracts'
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
