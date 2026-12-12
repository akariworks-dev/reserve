import type { PayloadRequest } from 'payload'

import { randomUUID } from 'node:crypto'

/** In the caller's transaction, lock shared resources in a deterministic order.
 * Even repeated attempts for the same slot must actually modify the row. */
export async function lockResources(
  req: PayloadRequest,
  collection: string,
  ids: readonly (number | string)[],
) {
  const bookingLock = randomUUID()
  for (const id of [...new Set(ids.map(String))].sort()) {
    await req.payload.db.updateOne({
      id,
      collection,
      data: { bookingLock },
      req,
      returning: false,
    })
  }
}
