import { createReservationEngine, ReservationError } from '@reserve/engine'
import { reservationCollections } from './collections.js'
import { createPayloadStorage } from './storage.js'

export { CatalogCapacityError } from './sync.js'
export { createPayloadStorage, reservationCollections }

const operations = [
  ['availability', 'search'], ['availability', 'check'], ['bookings', 'create'], ['bookings', 'confirm'],
  ['bookings', 'previewReschedule'], ['bookings', 'reschedule'], ['bookings', 'cancel'], ['holds', 'create'],
  ['holds', 'release'], ['holds', 'convert'],
]

export function reservationPlugin({
  authorize, serialize, layout, policies, cancellationNoticeMinutes, rescheduleNoticeMinutes, calendarTimeoutMs, holdMs,
  pendingUntil, rescheduleStatus, collectionPrefix, slotStepMinutes, transitionPolicies,
}) {
  if (typeof authorize !== 'function') throw new TypeError('An authorization policy is required')
  return config => ({
    ...config,
    collections: [...(config.collections ?? []), ...reservationCollections({ collectionPrefix })],
    endpoints: [
      ...(config.endpoints ?? []),
      ...operations.map(([group, name]) => ({
        method: 'post',
        path: '/reserve/' + group + '/' + name,
        async handler(req) {
          const respond = (body, status) => Response.json(body, {
            status, headers: { 'cache-control': 'no-store' },
          })
          const input = await req.json?.().catch(() => null)
          if (!input || typeof input !== 'object' || Array.isArray(input)) {
            return respond({ error: 'invalid_input' }, 400)
          }
          // The host checks membership, permissions, CSRF and quotas. Never
          // take scope, principal or time zone directly from a client.
          const context = await authorize(req, group + '.' + name, input)
          if (!context) return respond({ error: 'forbidden' }, 403)
          const { scope, actor, timezone, externalBusy, allowDurationOverride } = context
          const joined = req.transactionID != null
          const storage = createPayloadStorage(req.payload, { scope, serialize, layout, collectionPrefix, req: joined ? req : undefined })
          const engine = createReservationEngine({
            allowDurationOverride, pendingUntil, rescheduleStatus,
            slotStepMinutes, allowOffGrid: context.allowOffGrid,
            allowExpiredReschedule: context.allowExpiredReschedule,
            policies: [...(policies ?? []), ...(context.policies ?? [])],
            transitionPolicies: [...(transitionPolicies ?? []), ...(context.transitionPolicies ?? [])],
            storage, actor, timezone, externalBusy, calendarTimeoutMs, cancellationNoticeMinutes, rescheduleNoticeMinutes, holdMs,
          })
          try {
            const result = await engine[group][name](input)
            return respond(result, name === 'create' ? 201 : 200)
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
