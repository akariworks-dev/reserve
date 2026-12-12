import type { CollectionAfterChangeHook } from 'payload'

import type { ResolvedReservationPluginConfig } from '../../types.js'

export const onStatusChange =
  (config: ResolvedReservationPluginConfig): CollectionAfterChangeHook =>
  async ({ collection, context, doc, operation, previousDoc, req }) => {
    if (context?.skipReservationHooks) {
      return doc
    }
    // On create Payload passes previousDoc: {} (not undefined) — there is no
    // previous status, so status-change hooks must not fire (afterBookingCreate
    // covers creation).
    if (operation !== 'update') {
      return doc
    }
    // Payload applies response selection before afterChange. Recover only the
    // missing status for the callback and leave the response projection intact.
    const current =
      typeof doc.status === 'string'
        ? doc
        : await req.payload.db.findOne({
            collection: collection.slug,
            req,
            where: { id: { equals: doc.id } },
          })
    if (
      !previousDoc?.status ||
      typeof current?.status !== 'string' ||
      previousDoc.status === current.status
    ) {
      return doc
    }

    const prev = previousDoc.status as string
    const next = current.status
    const snapshot = { ...doc, status: next }

    if (config.hooks?.afterStatusChange) {
      for (const hook of config.hooks.afterStatusChange) {
        try {
          await hook({ doc: snapshot, newStatus: next, previousStatus: prev, req })
        } catch (err) {
          req.payload.logger.error({
            err,
            msg: `afterStatusChange hook failed for reservation ${doc.id}`,
          })
        }
      }
    }

    if (next === config.statusMachine.confirmStatus && config.hooks?.afterBookingConfirm) {
      for (const hook of config.hooks.afterBookingConfirm) {
        try {
          await hook({ doc: snapshot, req })
        } catch (err) {
          req.payload.logger.error({
            err,
            msg: `afterBookingConfirm hook failed for reservation ${doc.id}`,
          })
        }
      }
    }
    if (next === config.statusMachine.cancelStatus && config.hooks?.afterBookingCancel) {
      for (const hook of config.hooks.afterBookingCancel) {
        try {
          await hook({ doc: snapshot, req })
        } catch (err) {
          req.payload.logger.error({
            err,
            msg: `afterBookingCancel hook failed for reservation ${doc.id}`,
          })
        }
      }
    }

    return doc
  }
