import type { CollectionBeforeChangeHook } from 'payload'

import { ValidationError } from 'payload'

import type { PluginT } from '../../translations/index.js'
import type { ResolvedReservationPluginConfig } from '../../types.js'
import type { ResolvedItem } from '../../utilities/resolveReservationItems.js'

import { readByIds } from '../../adapters/payload/catalog.js'
import {
  mergeReservationData,
  schedulingFieldsChanged,
} from '../../utilities/reservationChanges.js'
import { extractId, resolveReservationItems } from '../../utilities/resolveReservationItems.js'

/**
 * Rejects bookings against an inactive service or resource.
 *
 * MUST run AFTER expandRequiredResources — that hook injects a service's
 * requiredResources into items[] with no active check of its own, so running
 * earlier would let an inactive pool through. MUST run BEFORE validateConflicts
 * so a cheap rejection precedes the expensive coarse-overlap queries.
 */
export const validateActive =
  (config: ResolvedReservationPluginConfig): CollectionBeforeChangeHook =>
  async ({ context, data, operation, originalDoc, req }) => {
    if (context?.skipReservationHooks || !config.enforceActive) {
      return data
    }

    // Validate the merged document — Payload usually backfills update patches
    // from originalDoc before beforeChange, but the hook must not rely on it.
    const merged = mergeReservationData(
      data as Record<string, unknown>,
      originalDoc as Record<string, unknown> | undefined,
    )

    let items: ResolvedItem[]
    let previous: ResolvedItem[]
    try {
      items = resolveReservationItems(merged)
      // On update, only re-check references that actually changed. Otherwise a
      // service deactivated after booking would make its existing reservations
      // permanently uneditable.
      previous =
        operation === 'update'
          ? resolveReservationItems((originalDoc ?? {}) as Record<string, unknown>)
          : []
    } catch {
      // A malformed items[] is calculateEndTime's and validateConflicts' error
      // to raise, and only on a real scheduling change. Rows written before
      // that validation existed — or seeded via context.skipReservationHooks —
      // must stay editable for benign edits, exactly as they were before this
      // hook was added.
      return data
    }

    const previousKeys = new Set(
      previous.map((p) => `${String(extractId(p.service))}|${String(extractId(p.resource))}`),
    )

    // A reschedule keeps the same (service, resource) pair, so the pair-only
    // skip below would wave it through even though availability refuses to
    // offer any slot on an inactive resource. Compare scheduling VALUES too —
    // deliberately WITHOUT blockingStatuses, so confirming or cancelling an
    // existing booking stays possible after its references are deactivated.
    const schedulingChanged =
      operation === 'update' &&
      schedulingFieldsChanged({
        data: data as Record<string, unknown>,
        originalDoc: originalDoc as Record<string, unknown> | undefined,
      })

    // A single-entry items[] still holds resource/service ids distinct from the
    // top-level fields, so the error path must key off whether items[] is
    // actually populated on the merged doc — not off the resolved item count,
    // which is always >= 1 and collapses a real items.0.* mismatch onto the
    // (wrong) top-level `resource`/`service` path.
    const hasItemsArray = Array.isArray(merged.items) && (merged.items as unknown[]).length > 0

    const candidates = items
      .map((item, index) => ({ index, item }))
      .filter(
        ({ item }) =>
          operation !== 'update' ||
          schedulingChanged ||
          !previousKeys.has(`${String(item.service)}|${String(item.resource)}`),
      )
    const services = await readByIds(
      req.payload,
      config.slugs.services,
      candidates.flatMap(({ item }) => (item.service === undefined ? [] : [item.service])),
      req,
    )
    const resources = await readByIds(
      req.payload,
      config.slugs.resources,
      candidates.map(({ item }) => item.resource),
      req,
    )
    for (const { index, item } of candidates) {
      // A synthesised parent item (B1) has no items[] index — report it against
      // the top-level field instead of a path that does not exist.
      const prefix = hasItemsArray && !item.fromParent ? `items.${index}.` : ''

      for (const [kind, id, catalog, key] of [
        ['service', item.service, services, 'errorServiceInactive'],
        ['resource', item.resource, resources, 'errorResourceInactive'],
      ] as const) {
        if (id === undefined) {
          continue
        }

        const doc = catalog.get(String(id))
        if (doc && doc.active === false) {
          throw new ValidationError({
            errors: [
              {
                message: (req.t as PluginT)(`reservation:${key}`, {
                  name: (doc.name as string) ?? String(id),
                }),
                path: `${prefix}${kind}`,
              },
            ],
          })
        }
      }
    }

    return data
  }
