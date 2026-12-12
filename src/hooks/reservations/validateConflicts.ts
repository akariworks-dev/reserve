import type { CollectionBeforeChangeHook } from 'payload'

import { ValidationError } from 'payload'

import type { PluginT } from '../../translations/index.js'
import type { ResolvedReservationPluginConfig } from '../../types.js'

import { consumeHold } from '../../adapters/payload/consumeHold.js'
import { checkPlan } from '../../application/checkPlan.js'
import {
  mergeReservationData,
  schedulingFieldsChanged,
} from '../../utilities/reservationChanges.js'
import { createReserveDebug } from '../../utilities/reserveDebug.js'
import { resolveReservationItems } from '../../utilities/resolveReservationItems.js'

export const validateConflicts =
  (config: ResolvedReservationPluginConfig): CollectionBeforeChangeHook =>
  async ({ context, data, operation, originalDoc, req }) => {
    if (context?.skipReservationHooks) {
      return data
    }

    const dbg = createReserveDebug(req.payload.logger, config.debug)

    const isUpdate = operation === 'update'

    // Skip when an update touches no scheduling-relevant field, so reservations
    // booked under older buffers/schedules can still take benign edits.
    if (
      isUpdate &&
      !schedulingFieldsChanged({
        blockingStatuses: config.statusMachine.blockingStatuses,
        data: data as Record<string, unknown>,
        originalDoc: originalDoc as Record<string, unknown> | undefined,
      })
    ) {
      return data
    }

    // Validate the merged document — Payload usually backfills update patches
    // from originalDoc before beforeChange, but the hook must not rely on it.
    const source = isUpdate
      ? mergeReservationData(
          data as Record<string, unknown>,
          originalDoc as Record<string, unknown> | undefined,
        )
      : (data as Record<string, unknown>)

    const items = resolveReservationItems(source)

    if (items.length === 0) {
      return data
    }

    for (let i = 0; i < items.length; i++) {
      const item = items[i]

      // An item with no endTime has no window, which makes every check below a
      // no-op: the coarse overlap query filters on endTime and itemsToOccupancies
      // skips it. This used to `continue`, so a booking that could not be bounded
      // was checked against nothing at all. calculateEndTime's chokepoint makes
      // the state unreachable through the collection's own hook chain; a host
      // that reorders or replaces hooks via `collectionOverrides.reservations`
      // can still reach it, and refusing is the only safe answer.
      if (!item.endTime) {
        throw new ValidationError({
          errors: [
            {
              message: 'endTime is required before a reservation can be conflict-checked',
              path: items.length > 1 && !item.fromParent ? `items.${i}.endTime` : 'endTime',
            },
          ],
        })
      }
    }
    if (!isUpdate && config.slotHolds.enabled && typeof context?.holdToken === 'string') {
      await consumeHold(req, config.slugs.holds, context.holdToken, items)
    }
    const conflict = await checkPlan(config, req, items, dbg, {
      excludeReservationId: isUpdate ? originalDoc?.id : undefined,
    })
    if (conflict) {
      const { index, reason } = conflict
      throw new ValidationError({
        errors: [
          {
            message: reason ?? (req.t as PluginT)('reservation:errorConflict'),
            path:
              items.length > 1 && !items[index].fromParent
                ? `items.${index}.startTime`
                : 'startTime',
          },
        ],
      })
    }
    return data
  }
