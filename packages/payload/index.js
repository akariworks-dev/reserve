import { operations, ReservationError } from '@akariworks/reserve-contracts'
import { createReserveFactory } from '@akariworks/reserve'
import { reservationCollections } from './collections.js'
import { createPayloadStorage } from './storage.js'

export { CatalogCapacityError } from '@akariworks/reserve/admin'
export { createPayloadStorage, reservationCollections }

export function reservationPlugin({
  authorize, serialize, layout, definitions, outbox, observe, plugins, policies, transitionPolicies, collectionPrefix, ...rules
}) {
  if (typeof authorize !== 'function') throw new TypeError('An authorization policy is required')
  const bind = createReserveFactory({ rules, definitions, outbox, observe, plugins, policies, transitionPolicies })
  return config => ({
    ...config,
    collections: [...(config.collections ?? []), ...reservationCollections({ collectionPrefix })],
    endpoints: [
      ...(config.endpoints ?? []),
      ...operations.map(({ group, name, operation, path, success, validate }) => ({
        method: 'post',
        path,
        async handler(req) {
          const respond = (body, status) => Response.json(body, {
            status, headers: { 'cache-control': 'no-store' },
          })
          const joined = req.transactionID != null
          try {
            const input = await req.json?.().catch(() => null)
            validate(input)
            const context = await authorize(req, operation, input)
            if (!context) throw new ReservationError('forbidden', 403)
            const reserve = bind(scope => createPayloadStorage(req.payload, {
              scope, serialize, layout, collectionPrefix, req: joined ? req : undefined,
            }))
            const engine = reserve.forRequest(context)
            return respond(await engine[group][name](input), success)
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
