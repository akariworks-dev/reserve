import type { PayloadRequest } from 'payload'

import { APIError } from 'payload'

import type { ResolvedItem } from '../../utilities/resolveReservationItems.js'

import { resolveReservationItems } from '../../utilities/resolveReservationItems.js'

export class HoldUnavailable extends APIError {
  constructor() {
    super('Hold is unavailable or does not match the booking', 409)
  }
}

function sameAllocation(held: ResolvedItem, booked: ResolvedItem) {
  return (
    String(held.resource) === String(booked.resource) &&
    String(held.service) === String(booked.service) &&
    held.guestCount === booked.guestCount &&
    Date.parse(held.startTime) === Date.parse(booked.startTime) &&
    Date.parse(held.endTime) === Date.parse(booked.endTime)
  )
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
  if (!held.length || !held.every((claim) => items.some((item) => sameAllocation(claim, item)))) {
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
