import type { PayloadRequest } from 'payload'
import type { SeriesApi } from '@akariworks/reserve-contracts/series'
import type { Principal } from './index.js'

import { assertRequestFields, ConfigurationError } from '@akariworks/reserve/adapter'
import { readJson, routeError, respond } from './request.js'
import { executePreparedSeries } from '@akariworks/reserve-recurrence/adapter'
import { ReservationError, id } from '@akariworks/reserve-contracts'
import { seriesOperations } from '@akariworks/reserve-contracts/series'
import { configureBooking, configureRequests, type BookingRoutes } from './booking.js'
import type { reservationPlugin } from './index.js'
import { seriesCollection } from './collections.js'
import { routeStorage } from './storage.js'

type SeriesPrincipal = Omit<Principal, 'owner' | 'grants'> & { grants?: never }
export type { SeriesPrincipal }
export { seriesCollection }

// Both entry points bind the authenticated owner to the pinned session.
// Each operation prepares fresh request facts and keeps the journal private.
function bindSeries(
  route: ReturnType<typeof routeStorage>,
  { series, storageOptions }: Pick<ReturnType<typeof configureBooking>, 'series' | 'storageOptions'>,
  context: SeriesPrincipal | null,
) {
  if (!context) throw new ReservationError('forbidden', 403)
  assertRequestFields(context)
  const { scope, principal, timezone, providers, offering, policies } = context
  const owner = 'owner' in context ? context.owner : undefined
  if (owner !== undefined && owner !== principal) throw new ReservationError('forbidden', 403)
  for (const key of ['grants', 'externalBusy']) {
    if (key in context) throw new ConfigurationError('unknown_field', key)
  }
  const request = { scope: id(scope), actor: id(principal), timezone, providers, offering, requestPolicies: policies }
  const storage = route.storage({ ...storageOptions, scope: request.scope })
  return <K extends keyof SeriesApi>(operation: K, input: Parameters<SeriesApi[K]>[0]) =>
    executePreparedSeries({
      ...series(request),
      transaction: (readOnly, work) => storage.seriesTransaction(request.actor, readOnly, work),
    }, operation, input)
}

/** The host authorizes the owner and must roll back its active transaction on any failure. */
export function seriesInTransaction(
  req: PayloadRequest,
  options: Omit<BookingRoutes, 'authorize'> & { context: SeriesPrincipal },
): Pick<SeriesApi, 'create' | 'get'> {
  const route = routeStorage(req)
  if (!route.joined) throw new ReservationError('transaction_lost', 503)
  const { context, ...settings } = options
  const execute = bindSeries(route, configureRequests(settings), context)
  return { create: input => execute('create', input), get: input => execute('get', input) }
}

export function reservationSeriesPlugin(options: Parameters<typeof reservationPlugin>[0] & {
  authorizeSeries(req: PayloadRequest, operation: keyof SeriesApi, input: unknown):
    SeriesPrincipal | null | Promise<SeriesPrincipal | null>
}): ReturnType<typeof reservationPlugin> {
  const { authorizeSeries, ...settings } = options
  if (typeof authorizeSeries !== 'function') throw new TypeError('A series authorization policy is required')
  const compiled = configureBooking(settings)
  return config => {
    const result = compiled.base(config)
    result.collections = [...(result.collections ?? []), seriesCollection(compiled.storageOptions)]
    result.endpoints ??= []
    for (const route of seriesOperations) {
      result.endpoints.push({
        path: route.path, method: 'post',
        async handler(req) {
          const storage = routeStorage(req)
          try {
            const input = await readJson(req)
            route.validate(input)
            const context = await authorizeSeries(req, route.name, input)
            const execute = bindSeries(storage, compiled, context)
            const data = await execute(route.name, input as Parameters<typeof executePreparedSeries>[2])
            return respond(data, route.success)
          } catch (error) {
            return routeError(req, storage.joined, route.name, error)
          }
        },
      })
    }
    return result
  }
}
