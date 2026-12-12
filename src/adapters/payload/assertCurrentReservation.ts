import type { PayloadRequest } from 'payload'

import { APIError } from 'payload'

import { schedulingFieldsChanged } from '../../utilities/reservationChanges.js'
import { extractId } from '../../utilities/resolveReservationItems.js'

/** After waiting for a resource lock on a read-committed database, Payload's
 * originalDoc may describe a different owner, slot or transition source.
 * Compare scheduling values directly, even on hosts without timestamps. */
export async function assertCurrentReservation(
  req: PayloadRequest,
  collection: string,
  originalDoc: Record<string, unknown>,
) {
  const current = await req.payload.db.findOne<{ id: number | string } & Record<string, unknown>>({
    collection,
    req,
    where: { id: { equals: originalDoc.id } },
  })
  if (
    !current ||
    current.status !== originalDoc.status ||
    String(extractId(current.customer)) !== String(extractId(originalDoc.customer)) ||
    schedulingFieldsChanged({ data: current, originalDoc })
  ) {
    throw new APIError(
      'Reservation changed during this update. Reload it before trying again.',
      409,
    )
  }
}
