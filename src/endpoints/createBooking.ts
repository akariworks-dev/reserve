import type { Endpoint } from 'payload'

import type { ResolvedReservationPluginConfig } from '../types.js'

import { HoldUnavailable } from '../adapters/payload/consumeHold.js'
import { prepareBooking } from '../adapters/payload/createBooking.js'
import { flattenRelations } from '../utilities/flattenRelations.js'
import {
  isTransientWriteConflict,
  retryOnWriteConflict,
} from '../utilities/retryOnWriteConflict.js'

export function createBookingEndpoint(config: ResolvedReservationPluginConfig): Endpoint {
  return {
    handler: async (req) => {
      let data: Record<string, unknown>
      try {
        data = (await req.json?.()) as Record<string, unknown>
      } catch {
        return Response.json({ error: 'Invalid JSON body' }, { status: 400 })
      }
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        return Response.json({ error: 'A JSON object body is required' }, { status: 400 })
      }

      if (
        data.holdToken !== undefined &&
        (!config.slotHolds.enabled || typeof data.holdToken !== 'string' || !data.holdToken)
      ) {
        return Response.json({ error: 'Invalid hold token' }, { status: 400 })
      }
      const create = await prepareBooking(config, req, data)
      if (!create) {
        const error =
          !req.user && data.customer != null
            ? 'Anonymous bookings cannot set a customer'
            : 'Not permitted to create this booking'
        return Response.json({ error }, { status: 403 })
      }

      let reservation: Record<string, unknown>
      try {
        reservation = await retryOnWriteConflict(create, { db: req.payload.db, req })
      } catch (err) {
        if (err instanceof HoldUnavailable) {
          return Response.json({ error: err.message }, { status: 409 })
        }
        // A conflict that survived every attempt is contention, not a bad request:
        // the caller should try again rather than change anything.
        if (isTransientWriteConflict(err)) {
          return Response.json(
            {
              error: 'That slot is being booked by someone else. Please try again.',
              retryable: true,
            },
            { status: 409 },
          )
        }
        // An access denial raised anywhere under the create (a consumer hook,
        // a field-level rule) is an authorization failure, not a 500.
        if ((err as { status?: number })?.status === 403) {
          return Response.json({ error: 'Not permitted to create this booking' }, { status: 403 })
        }
        throw err
      }

      // Never expose the cancellation token in the HTTP response — it is delivered
      // to the guest by the host project via the afterBookingCreate hook.
      //
      // Re-read at depth 0 first: the create ran with access overridden, and
      // Payload populates relationships under the same override, skipping
      // field-level read access — the raw doc carried the customer's staff-only
      // `notes` and, under resourceOwnerMode, the resource owner's user record.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const flat = (await (req.payload.findByID as any)({
        id: reservation.id,
        collection: config.slugs.reservations,
        depth: 0,
        disableErrors: true,
        req,
      }).catch(() => null)) as null | Record<string, unknown>
      const { cancellationToken: _cancellationToken, ...safeReservation } =
        flat ?? flattenRelations(reservation)

      return Response.json(safeReservation, { status: 201 })
    },
    method: 'post',
    path: '/reserve/book',
  }
}
