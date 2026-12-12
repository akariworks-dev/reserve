import type { CollectionAfterDeleteHook, CollectionBeforeChangeHook, PayloadRequest } from 'payload'

import { randomUUID } from 'node:crypto'
import { APIError } from 'payload'

import type { ID, Row } from './catalog.js'

import { extractId } from '../../utilities/resolveReservationItems.js'
import { requireWriteTransaction } from '../../utilities/transactionSupport.js'
import { lockResources } from './lockResources.js'

/** Content version excludes administrative edits and lock writes. */
function rules(row: Row) {
  const pools = Array.isArray(row.requiredResources) ? row.requiredResources : []
  return JSON.stringify([
    row.active !== false,
    row.durationType ?? 'fixed',
    row.duration,
    row.bufferTimeBefore,
    row.bufferTimeAfter,
    row.allowGuestBooking ?? 'inherit',
    pools.map((value) => String(extractId(value))).sort(),
  ])
}

/** Lock after the ordered resource set. A changed requirement can add a
 * lower-sorting resource, so restart the whole command instead of widening
 * its lock set. A write also forces snapshot conflicts on MongoDB. */
export async function lockCatalog(
  req: PayloadRequest,
  collection: string,
  services: ReadonlyMap<string, Row>,
) {
  for (const id of [...services.keys()].sort()) {
    const current = await req.payload.db.updateOne({
      id,
      collection,
      data: { bookingLock: randomUUID() },
      req,
    })
    if (!current || rules(current as unknown as Row) !== rules(services.get(id)!)) {
      throw new APIError('Service rules changed. Reload availability before retrying.', 409)
    }
  }
}

/** Lock the parent on changes, moves and deletes, including the first
 * schedule for a resource. A row lock on existing schedules would miss inserts. */
export function scheduleLocks(resources: string) {
  const beforeChange: CollectionBeforeChangeHook = async ({ data, originalDoc, req }) => {
    await requireWriteTransaction(req)
    const ids = [extractId(originalDoc?.resource), extractId(data.resource)].filter(
      (id): id is ID => id !== undefined,
    )
    await lockResources(req, resources, ids)
    return data
  }
  const afterDelete: CollectionAfterDeleteHook = async ({ doc, req }) => {
    const resource = extractId(doc.resource)
    if (resource !== undefined) {
      await lockResources(req, resources, [resource])
    }
    return doc
  }
  return { afterDelete, beforeChange }
}
