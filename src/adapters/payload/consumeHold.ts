import type { PayloadRequest } from 'payload'

import { APIError } from 'payload'

import type { ResolvedItem } from '../../utilities/resolveReservationItems.js'

import { resolveReservationItems } from '../../utilities/resolveReservationItems.js'

export class HoldUnavailable extends APIError {
  constructor() {
    super('Hold is unavailable or does not match the booking', 409)
  }
}

function allocationKey(item: ResolvedItem) {
  return JSON.stringify([
    String(item.resource),
    String(item.service),
    item.guestCount,
    Date.parse(item.startTime),
    Date.parse(item.endTime),
  ])
}

/** The resource locks serialize conversions. Check every allocation before
 * consuming the shared token. A later validation failure restores the whole hold. */
export async function consumeHold(
  req: PayloadRequest,
  collection: string,
  token: string,
  items: ResolvedItem[],
) {
  if ((await req.transactionID) == null) {
    throw new APIError('Hold conversion requires database transactions', 503)
  }
  const { db } = req.payload
  const active = () => ({
    expiresAt: { greater_than: new Date().toISOString() },
    token: { equals: token },
  })
  const hold = await db.findOne<{ id: number | string } & Record<string, unknown>>({
    collection,
    req,
    where: active(),
  })
  if (!hold) {
    throw new HoldUnavailable()
  }
  const held = resolveReservationItems(hold)
  // Multi-stage snapshots have explicit services on every line. A new stage
  // or a newly required pool changes the customer's checkout contract.
  const booked = new Set(items.map(allocationKey))
  const explicit = Array.isArray(hold.items) && hold.items.some((row) => row.service != null)
  if (
    (explicit && items.length !== held.length) ||
    !held.length ||
    !held.every((claim) => booked.delete(allocationKey(claim)))
  ) {
    throw new HoldUnavailable()
  }
  const consumed = await db.deleteOne({
    collection,
    req,
    where: { ...active(), id: { equals: hold.id } },
  })
  if (!consumed) {
    throw new HoldUnavailable()
  }
}
