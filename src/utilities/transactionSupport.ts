import type { CollectionBeforeChangeHook, Payload, PayloadRequest } from 'payload'

import { APIError } from 'payload'

export class ReservationTransactionRequired extends APIError {
  constructor() {
    super('Reservation writes require a database transaction', 503)
  }
}

/** A boot probe cannot guarantee the current write is transactional. Payload
 * may leave a promise resolving to null when the adapter skips BEGIN. */
export async function requireWriteTransaction(req: PayloadRequest) {
  if (!(await req.transactionID)) {
    throw new ReservationTransactionRequired()
  }
}

export const guardReservationWrite: CollectionBeforeChangeHook = async ({ context, data, req }) => {
  if (!context?.skipReservationHooks) {
    await requireWriteTransaction(req)
  }
  return data
}

/** Check both BEGIN and rollback without persisting a change. Mongoose
 * returns null from BEGIN when connected to a standalone server. */
export async function supportsTransactions(payload: Payload): Promise<boolean> {
  const db = payload.db as {
    beginTransaction?: (options?: unknown) => Promise<null | number | string>
    rollbackTransaction?: (id: unknown) => Promise<void>
  }

  if (typeof db?.beginTransaction !== 'function' || typeof db.rollbackTransaction !== 'function') {
    return false
  }

  try {
    const id = await db.beginTransaction()
    if (!id) {
      return false
    }
    await db.rollbackTransaction(id)
    return true
  } catch {
    // An adapter that throws here cannot give us a transaction, which is the
    // only thing the caller needs to know.
    return false
  }
}
