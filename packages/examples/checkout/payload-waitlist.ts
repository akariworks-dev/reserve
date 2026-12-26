import type { CollectionConfig, PayloadRequest } from 'payload'
import { waitlistOwnerInTransaction } from '@akariworks/reserve-payload/waitlist'

// Example application data. This collection is never installed by Reserve.
const deny = () => false
export const visitLinks: CollectionConfig = {
  slug: 'visit-links',
  access: { create: deny, read: deny, update: deny, delete: deny },
  fields: [
    { name: 'bookingRef', type: 'text', required: true, unique: true },
    { name: 'entryRef', type: 'text', required: true, unique: true },
  ],
}

type TrustedOptions = Parameters<typeof waitlistOwnerInTransaction>[1]
type Accept = Parameters<ReturnType<typeof waitlistOwnerInTransaction>['accept']>[0]

// The caller authorizes the customer and starts the transaction. Only the
// command comes from the client. Roll back the host transaction on any error.
export async function acceptVisit(req: PayloadRequest, options: TrustedOptions, command: Accept) {
  const { scope } = options
  const owner = waitlistOwnerInTransaction(req, options)
  const accepted = await owner.accept(command)
  const bookingRef = JSON.stringify([scope, accepted.booking.id])
  const entryRef = JSON.stringify([scope, accepted.entryId])
  const local = { collection: 'visit-links' as const, req, overrideAccess: true }
  // An acceptance replay returns the original receipt. Never overwrite the
  // current status of an appointment with the status in that receipt.
  const { docs } = await req.payload.find({
    ...local, where: { bookingRef: { equals: bookingRef } }, limit: 1,
  })
  const link = docs[0] ?? await req.payload.create({ ...local, data: { bookingRef, entryRef } })
  if (link.entryRef !== entryRef) throw Error('Visit linked to a different waitlist entry')
  return { linkId: link.id, accepted }
}
