import type { ReserveOptions } from '@akariworks/reserve'
import type { Config, PayloadRequest } from 'payload'
import type { Options, Principal } from './index.js'
import { operations, ReservationError, type Operation } from '@akariworks/reserve-contracts'
import { ConfigurationError, createRequestFactories } from '@akariworks/reserve/adapter'
import { reservationCollections } from './collections.js'
import { readJson, routeError, respond } from './request.js'
import { routeStorage } from './storage.js'

export type BookingRoutes = Options & Pick<ReserveOptions, 'settings' | 'constraints' | 'policies' | 'plugins' | 'definitions' | 'outbox' | 'observe'> & {
  authorize(req: PayloadRequest, operation: Operation, input: unknown):
    Principal | null | Promise<Principal | null>
}

export function configureRequests(options: Omit<BookingRoutes, 'authorize'>):
  ReturnType<typeof createRequestFactories> & { storageOptions: Options } {
  const {
    onTransaction, serialize, layout, collectionPrefix, readLocalOccupancy, ...reserve
  } = options
  const storageOptions = { onTransaction, serialize, layout, collectionPrefix, readLocalOccupancy }
  for (const key of ['clock', 'newId']) {
    if (Object.hasOwn(reserve, key)) throw new ConfigurationError('unknown_field', key)
  }
  return { ...createRequestFactories(reserve), storageOptions }
}

export function configureBooking(options: BookingRoutes): {
  base: (config: Config) => Config
  series: ReturnType<typeof createRequestFactories>['series']
  storageOptions: Options
} {
  const { authorize, ...settings } = options
  if (typeof authorize !== 'function') throw new TypeError('An authorization policy is required')
  const { booking, series, storageOptions } = configureRequests(settings)
  const base = (config: Config): Config => ({
    ...config,
    collections: [...(config.collections ?? []), ...reservationCollections(storageOptions)],
    endpoints: [
      ...(config.endpoints ?? []),
      ...operations.map(({ group, name, operation, path, success, validate }) => ({
        method: 'post' as const,
        path,
        async handler(req: PayloadRequest) {
          const { joined, storage } = routeStorage(req)
          try {
            const input = await readJson(req)
            validate(input)
            const context = await authorize(req, operation, input)
            if (!context) throw new ReservationError('forbidden', 403)
            const engine = booking(scope => storage({ scope, ...storageOptions }), context)
            // Both the operation path and its field validator come from the contract registry.
            const methods = engine[group as keyof typeof engine]
            const run = (methods as Record<string, (input: unknown) => Promise<unknown>>)[name]
            return respond(await run(input), success)
          } catch (error) {
            return routeError(req, joined, operation, error)
          }
        },
      })),
    ],
  })
  return { base, series, storageOptions }
}
