import type { CollectionAfterChangeHook, CollectionBeforeChangeHook } from 'payload'

import { APIError } from 'payload'

import type { Row } from '../../adapters/payload/catalog.js'

import { extractId } from '../../utilities/resolveReservationItems.js'

function key(row: Row) {
  function line(item: Row) {
    return [
      String(extractId(item.resource)),
      String(extractId(item.service)),
      Date.parse(item.startTime as string),
      Date.parse(item.endTime as string),
      item.guestCount ?? 1,
    ]
  }
  return JSON.stringify([
    line(row),
    row.status,
    row.revision,
    Array.isArray(row.items) ? row.items.map(line) : [],
  ])
}

/** Payload runs field hooks after collection beforeChange. An extension that
 * mutates already checked fields there must roll back, even for selected reads. */
export function verifiedPlan() {
  const validated = new WeakMap<object, string>()
  const capture: CollectionBeforeChangeHook = async ({ context, data, originalDoc, req }) => {
    if (context.skipReservationHooks) {
      return data
    }
    if ((await req.transactionID) == null) {
      throw new APIError('Custom reservation fields require database transactions', 503)
    }
    validated.set(data, key({ ...originalDoc, ...data }))
    return data
  }
  const verify: CollectionAfterChangeHook = async ({ collection, context, data, doc, req }) => {
    if (context.skipReservationHooks) {
      return doc
    }
    const expected = validated.get(data)
    validated.delete(data)
    const saved = await req.payload.db.findOne<{ id: number | string } & Row>({
      collection: collection.slug,
      req,
      where: { id: { equals: doc.id } },
    })
    if (!saved || key(saved) !== expected) {
      throw new APIError('A field hook changed the validated reservation plan', 409)
    }
    return doc
  }
  return { capture, verify }
}
