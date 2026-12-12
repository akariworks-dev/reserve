import type { PayloadRequest } from 'payload'

import { APIError } from 'payload'

import type { ReservationVersioning } from '../../types.js'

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
    (current.revision ?? 0) !== (originalDoc.revision ?? 0) ||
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

/** A single strong, quoted decimal over HTTP, or a number in trusted Local API context. */
export function assertExpectedRevision(
  header: null | string | undefined,
  local: unknown,
  current: number,
  mode: ReservationVersioning,
) {
  let expected = local
  if (header != null) {
    expected = /^"(?:0|[1-9]\d*)"$/.test(header) ? Number(header.slice(1, -1)) : NaN
  }
  if (expected === undefined) {
    if (mode === 'required') {
      throw new APIError('An expected reservation revision is required', 428)
    }
    return
  }
  if (typeof expected !== 'number' || !Number.isSafeInteger(expected) || expected < 0) {
    throw new APIError('Invalid reservation revision', 400)
  }
  if (expected !== current) {
    throw new APIError('Reservation changed. Reload before updating.', 409)
  }
}
