import type { PayloadRequest } from 'payload'

import { APIError } from 'payload'

import type { ResolvedItem } from '../../utilities/resolveReservationItems.js'

export class HoldUnavailable extends APIError {
  constructor() {
    super('Hold is unavailable or does not match the booking', 409)
  }
}

/** After locking all resources, remove the exact claim on this transaction.
 * Subsequent checks see the other holds. A rejected booking rolls this back. */
export async function consumeHold(
  req: PayloadRequest,
  collection: string,
  token: string,
  items: ResolvedItem[],
) {
  if ((await req.transactionID) == null) {
    throw new APIError('Hold conversion requires database transactions', 503)
  }
  const matches = items
    .filter((item) => item.service != null)
    .map((item) => ({
      endTime: { equals: new Date(item.endTime).toISOString() },
      guestCount: { equals: item.guestCount },
      resource: { equals: item.resource },
      service: { equals: item.service },
      startTime: { equals: new Date(item.startTime).toISOString() },
    }))
  const consumed =
    matches.length > 0 &&
    (await req.payload.db.deleteOne({
      collection,
      req,
      where: {
        and: [
          { token: { equals: token } },
          { expiresAt: { greater_than: new Date().toISOString() } },
          { or: matches },
        ],
      },
    }))
  if (!consumed) {
    throw new HoldUnavailable()
  }
}
