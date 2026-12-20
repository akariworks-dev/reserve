import type { Catalog, Schedule, Storage } from '@akariworks/reserve/storage'
import type { EngineOptions, RequestContext, ReserveOptions, Rules } from '@akariworks/reserve'
import type { Admin } from '@akariworks/reserve/admin'
import type { Operation } from '@akariworks/reserve-contracts'
import type { Config, Payload, PayloadRequest } from 'payload'
import { operations, ReservationError } from '@akariworks/reserve-contracts'
import { createReserveFactory } from '@akariworks/reserve'
import { reservationCollections } from './collections.js'
import { readJson } from './request.js'
import { createPayloadStorage as createStorage } from './storage.js'

export { CatalogCapacityError } from '@akariworks/reserve/admin'
export type { Operation } from '@akariworks/reserve-contracts'
export type Principal = RequestContext
export type Options = { collectionPrefix?: string; layout?: 'indexed' | 'embedded'; serialize?: boolean }
export { reservationCollections }

export function createPayloadStorage(payload: Payload, options: Options & { scope: string; req?: PayloadRequest }):
  Storage & {
    syncCatalog: Admin['catalog']['apply']
    seed(catalog: Catalog): Promise<void>
    setSchedules(resourceId: string, schedules: Schedule[], revision: number): Promise<number>
  } {
  return createStorage(payload, options)
}

export function reservationPlugin(options: Options & Rules & Pick<ReserveOptions, 'plugins' | 'definitions' | 'outbox' | 'observe'> & Pick<EngineOptions, 'policies' | 'transitionPolicies'> & {
  authorize(req: PayloadRequest, operation: Operation, input: unknown):
    Principal | null | Promise<Principal | null>
}): (config: Config) => Config {
  const {
    authorize, serialize, layout, definitions, outbox, observe, plugins, policies, transitionPolicies, collectionPrefix, ...rules
  } = options
  if (typeof authorize !== 'function') throw new TypeError('An authorization policy is required')
  const bind = createReserveFactory({ rules, definitions, outbox, observe, plugins, policies, transitionPolicies })
  return config => ({
    ...config,
    collections: [...(config.collections ?? []), ...reservationCollections({ collectionPrefix })],
    endpoints: [
      ...(config.endpoints ?? []),
      ...operations.map(({ group, name, operation, path, success, validate }) => ({
        method: 'post' as const,
        path,
        async handler(req: PayloadRequest) {
          const respond = (body: unknown, status: number) => Response.json(body, {
            status, headers: { 'cache-control': 'no-store' },
          })
          const joined = req.transactionID != null
          try {
            const input = await readJson(req).catch(() => null)
            validate(input)
            const context = await authorize(req, operation, input)
            if (!context) throw new ReservationError('forbidden', 403)
            const reserve = bind(scope => createPayloadStorage(req.payload, {
              scope, serialize, layout, collectionPrefix, req: joined ? req : undefined,
            }))
            const engine = reserve.forRequest(context)
            // Both the operation path and its field validator come from the contract registry.
            const methods = engine[group as keyof typeof engine]
            const run = (methods as Record<string, (input: unknown) => Promise<unknown>>)[name]
            return respond(await run(input), success)
          } catch (error) {
            if (joined) throw error // The outer checkout must roll back on failure.
            if (error instanceof ReservationError) return respond({ error: error.code }, error.status)
            throw error
          }
        },
      })),
    ],
  })
}
