import type { PayloadRequest } from 'payload'
import type { SeriesApi } from '@akariworks/reserve-contracts/series'
import type { Principal } from './index.js'

import { readJson } from './request.js'
import { executeSeries } from '@akariworks/reserve-recurrence/adapter'
import { ReservationError, id } from '@akariworks/reserve-contracts'
import { seriesOperations } from '@akariworks/reserve-contracts/series'
import { reservationPlugin } from './index.js'
import { seriesCollection } from './collections.js'
import { createPayloadStorage } from './storage.js'

type SeriesPrincipal = Omit<Principal, 'owner' | 'grants'>
export type { SeriesPrincipal }

export function reservationSeriesPlugin(options: Parameters<typeof reservationPlugin>[0] & {
  authorizeSeries(req: PayloadRequest, operation: keyof SeriesApi, input: unknown):
    SeriesPrincipal | null | Promise<SeriesPrincipal | null>
}): ReturnType<typeof reservationPlugin> {
  const { authorizeSeries, ...settings } = options
  if (typeof authorizeSeries !== 'function') throw new TypeError('A series authorization policy is required')
  const base = reservationPlugin(settings)
  const { authorize, collectionPrefix, serialize, layout, definitions, outbox, observe,
    plugins, policies = [], transitionPolicies = [], ...rules } = settings
  return config => {
    const result = base(config)
    result.collections = [...(result.collections ?? []), seriesCollection(collectionPrefix)]
    result.endpoints ??= []
    for (const route of seriesOperations) {
      result.endpoints.push({
        path: route.path, method: 'post',
        async handler(req) {
          const joined = req.transactionID != null
          const respond = (body: unknown, status: number) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } })
          try {
            if (req.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json')
              throw new ReservationError('unsupported_media_type', 415)
            const input = await readJson(req)
            route.validate(input)
            const context = await authorizeSeries(req, route.name, input)
            if (!context || ('owner' in context && context.owner !== undefined && context.owner !== context.principal))
              throw new ReservationError('forbidden', 403)
            const { scope, principal, timezone, providers, offering } = context
            const storage = createPayloadStorage(req.payload, {
              scope: id(scope), serialize, layout, collectionPrefix, req: joined ? req : undefined,
            })
            const series: Parameters<typeof executeSeries>[0] & { observe: typeof observe } = {
              scope, actor: id(principal), timezone, providers, offering,
              rules, definitions, outbox, observe, plugins,
              policies: [...policies, ...(context.policies ?? [])],
              transitionPolicies: [...transitionPolicies, ...(context.transitionPolicies ?? [])],
              transaction: (readOnly, work) => storage.seriesTransaction(principal, readOnly, work),
            }
            // The route checks allowed fields. Each command validates its values.
            const data = await executeSeries(series, route.name, input as Parameters<typeof executeSeries>[2])
            return respond(data, route.success)
          } catch (error) {
            if (joined) throw error
            if (!(error instanceof ReservationError)) {
              req.payload.logger.error({ err: error, msg: 'Reserve series operation failed', operation: route.name })
              return respond({ error: 'internal_error' }, 500)
            }
            const body: { error: string; occurrence?: number } = { error: error.code }
            if ('occurrence' in error && typeof error.occurrence === 'number' && Number.isInteger(error.occurrence))
              body.occurrence = error.occurrence
            return respond(body, error.status)
          }
        },
      })
    }
    return result
  }
}
