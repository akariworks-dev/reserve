import type { PayloadRequest } from 'payload'
import type { SeriesApi } from '@akariworks/reserve-contracts/series'
import type { Principal } from './index.js'

import { assertRequestFields, ConfigurationError } from '@akariworks/reserve/adapter'
import { readJson, routeError, respond } from './request.js'
import { executePreparedSeries } from '@akariworks/reserve-recurrence/adapter'
import { ReservationError, id } from '@akariworks/reserve-contracts'
import { seriesOperations } from '@akariworks/reserve-contracts/series'
import { configureBooking } from './booking.js'
import type { reservationPlugin } from './index.js'
import { seriesCollection } from './collections.js'
import { routeStorage } from './storage.js'

type SeriesPrincipal = Omit<Principal, 'owner' | 'grants'> & { grants?: never }
export type { SeriesPrincipal }

export function reservationSeriesPlugin(options: Parameters<typeof reservationPlugin>[0] & {
  authorizeSeries(req: PayloadRequest, operation: keyof SeriesApi, input: unknown):
    SeriesPrincipal | null | Promise<SeriesPrincipal | null>
}): ReturnType<typeof reservationPlugin> {
  const { authorizeSeries, ...settings } = options
  if (typeof authorizeSeries !== 'function') throw new TypeError('A series authorization policy is required')
  const { base, series, storageOptions } = configureBooking(settings)
  return config => {
    const result = base(config)
    result.collections = [...(result.collections ?? []), seriesCollection(storageOptions.collectionPrefix)]
    result.endpoints ??= []
    for (const route of seriesOperations) {
      result.endpoints.push({
        path: route.path, method: 'post',
        async handler(req) {
          const { joined, storage: bind } = routeStorage(req)
          try {
            const input = await readJson(req)
            route.validate(input)
            const context = await authorizeSeries(req, route.name, input)
            if (!context || ('owner' in context && context.owner !== undefined && context.owner !== context.principal))
              throw new ReservationError('forbidden', 403)
            assertRequestFields(context)
            for (const key of ['grants', 'externalBusy']) {
              if (key in context) throw new ConfigurationError('unknown_field', key)
            }
            const { scope, principal, timezone, providers, offering } = context
            const storage = bind({ scope: id(scope), ...storageOptions })
            const data = await executePreparedSeries({
              ...series({ scope, actor: id(principal), timezone, providers, offering, requestPolicies: context.policies }),
              transaction: (readOnly, work) => storage.seriesTransaction(principal, readOnly, work),
            }, route.name, input as Parameters<typeof executePreparedSeries>[2])
            return respond(data, route.success)
          } catch (error) {
            return routeError(req, joined, route.name, error)
          }
        },
      })
    }
    return result
  }
}
