import { createReservationEngine, ReservationError } from '@reserve/engine'
import { reservationCollections } from './collections.js'
import { createPayloadStorage } from './storage.js'

export { createPayloadStorage, reservationCollections }

const operations = [
  ['availability', 'search'], ['bookings', 'create'], ['bookings', 'confirm'],
  ['bookings', 'reschedule'], ['bookings', 'cancel'], ['holds', 'create'],
  ['holds', 'release'], ['holds', 'convert'],
]

export function reservationPlugin({ authorize, serialize, layout, policies, cancellationNoticeMinutes, calendarTimeoutMs, holdMs }) {
  if (typeof authorize !== 'function') throw new TypeError('An authorization policy is required')
  return config => ({
    ...config,
    collections: [...(config.collections ?? []), ...reservationCollections()],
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
          const { scope, actor, timezone, externalBusy } = context
          const storage = createPayloadStorage(req.payload, { scope, serialize, layout })
          const engine = createReservationEngine({
            storage, actor, timezone, policies, externalBusy, calendarTimeoutMs, cancellationNoticeMinutes, holdMs,
          })
          try {
            const result = await engine[group][name](input)
            return respond(result, name === 'create' ? 201 : 200)
          } catch (error) {
            if (error instanceof ReservationError) return respond({ error: error.code }, error.status)
            throw error
          }
        },
      })),
    ],
  })
}
