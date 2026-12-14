import { executeSeries } from '@akariworks/reserve-recurrence/adapter'
import { ReservationError, id } from '@akariworks/reserve-contracts'
import { seriesOperations } from '@akariworks/reserve-contracts/series'
import { reservationPlugin } from './index.js'
import { seriesCollection } from './collections.js'
import { createPayloadStorage } from './storage.js'

export function reservationSeriesPlugin({ authorizeSeries, ...options }) {
  if (typeof authorizeSeries !== 'function') throw new TypeError('A series authorization policy is required')
  const base = reservationPlugin(options)
  const { authorize, collectionPrefix, serialize, layout, definitions, outbox, observe,
    plugins, policies = [], transitionPolicies = [], ...rules } = options
  return config => {
    const result = base(config)
    result.collections.push(seriesCollection(collectionPrefix))
    for (const route of seriesOperations) {
      result.endpoints.push({
        path: route.path, method: 'post',
        async handler(req) {
          const joined = req.transactionID != null
          const respond = (body, status) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } })
          try {
            if (req.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json')
              throw new ReservationError('unsupported_media_type', 415)
            const input = await req.json().catch(() => { throw new ReservationError('invalid_json', 400) })
            route.validate(input)
            const context = await authorizeSeries(req, route.name, input)
            if (!context || (context.owner !== undefined && context.owner !== context.principal))
              throw new ReservationError('forbidden', 403)
            const { scope, principal, timezone, providers, offering } = context
            const storage = createPayloadStorage(req.payload, {
              scope: id(scope), serialize, layout, collectionPrefix, req: joined ? req : undefined,
            })
            const data = await executeSeries({
              scope, actor: id(principal), timezone, providers, offering,
              rules, definitions, outbox, observe, plugins,
              policies: [...policies, ...(context.policies ?? [])],
              transitionPolicies: [...transitionPolicies, ...(context.transitionPolicies ?? [])],
              transaction: (readOnly, work) => storage.seriesTransaction(principal, readOnly, work),
            }, route.name, input)
            return respond(data, route.success)
          } catch (error) {
            if (joined) throw error
            if (!(error instanceof ReservationError)) {
              req.payload.logger.error({ err: error, msg: 'Reserve series operation failed', operation: route.name })
              return respond({ error: 'internal_error' }, 500)
            }
            const body = { error: error.code }
            if (Number.isInteger(error.occurrence)) body.occurrence = error.occurrence
            return respond(body, error.status)
          }
        },
      })
    }
    return result
  }
}
