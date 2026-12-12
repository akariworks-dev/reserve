import type { CollectionBeforeChangeHook } from 'payload'

import { APIError } from 'payload'

import type { ResolvedReservationPluginConfig } from '../../types.js'

import {
  assertCurrentReservation,
  assertExpectedRevision,
} from '../../adapters/payload/assertCurrentReservation.js'
import { lockResources } from '../../adapters/payload/lockResources.js'
import {
  mergeReservationData,
  schedulingFieldsChanged,
} from '../../utilities/reservationChanges.js'
import { extractId } from '../../utilities/resolveReservationItems.js'

function resourceIds(doc: Record<string, unknown>) {
  const items = Array.isArray(doc.items) ? (doc.items as Record<string, unknown>[]) : []
  return [doc.resource, ...items.map((item) => item.resource)]
    .map(extractId)
    .filter((id): id is number | string => id !== undefined)
}

/**
 * Serialize concurrent bookings that claim the same resource.
 *
 * `validateConflicts` is a read-then-write: it queries for overlapping
 * reservations, then Payload inserts. Payload runs `create` inside a
 * transaction, but transactional isolation does not help here — snapshot
 * isolation lets N transactions each read "no conflict" and then insert N
 * DIFFERENT documents. A database raises a write conflict only when two
 * transactions touch the SAME document, and reservation rows are distinct.
 * Measured: 10 simultaneous bookings for one `quantity: 1` slot produced 10
 * confirmed reservations.
 *
 * This hook manufactures the missing contention. Before the conflict check
 * reads, it writes a throwaway value to each claimed resource's `bookingLock`
 * field on the booking's own transaction. Two bookings for one resource now
 * collide on that single document, and the database serializes them:
 *
 * - MongoDB fails the loser fast with a WriteConflict; its transaction aborts
 *   and nothing is inserted.
 * - Postgres/SQLite block the loser until the winner commits, then let it
 *   proceed — where `validateConflicts` now SEES the committed booking and
 *   rejects it through the normal path.
 *
 * Either way the outcome is correct. The write goes through the database
 * adapter rather than the Local API deliberately: this must not fire Resources
 * hooks, run its access control, or touch its version history.
 */
export const acquireBookingLock =
  (config: ResolvedReservationPluginConfig): CollectionBeforeChangeHook =>
  async ({ context, data, operation, originalDoc, req }) => {
    if (context?.skipReservationHooks) {
      return data
    }

    const previous = originalDoc as Record<string, unknown> | undefined
    const patch = data as Record<string, unknown>
    const update = operation === 'update' && previous
    if (config.reservationVersioning || config.outbox) {
      if ((await req.transactionID) == null) {
        throw new APIError('Reservation events and revisions require database transactions', 503)
      }
    }
    if (config.reservationVersioning) {
      const current = Number(previous?.revision ?? 0)
      if (update) {
        assertExpectedRevision(
          req.headers?.get?.('If-Match'),
          context?.expectedRevision,
          current,
          config.reservationVersioning,
        )
      }
      patch.revision = update ? current + 1 : 1
    }
    const statusChange = update && patch.status !== undefined && patch.status !== previous.status
    if (
      update &&
      !config.reservationVersioning &&
      !config.outbox &&
      !statusChange &&
      !schedulingFieldsChanged({ data: patch, originalDoc: previous })
    ) {
      return data
    }

    // Moving A -> B and A -> C must contend on A. A cancellation or a
    // confirmation must also serialize against a move from the same state.
    // Read raw IDs so a legacy duplicate item cannot block a cancellation.
    const ids = update
      ? [...resourceIds(previous), ...resourceIds(mergeReservationData(patch, previous))]
      : resourceIds(patch)
    await lockResources(req, config.slugs.resources, ids)
    if (update) {
      await assertCurrentReservation(req, config.slugs.reservations, previous)
    }
    return data
  }
