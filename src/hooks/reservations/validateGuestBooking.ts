import type { CollectionBeforeChangeHook } from 'payload'

import { randomUUID } from 'node:crypto'
import { ValidationError } from 'payload'

import type { PluginT } from '../../translations/index.js'

import { mergeReservationData } from '../../utilities/reservationChanges.js'

type GuestData = { email?: string; name?: string; phone?: string }

export const validateGuestBooking: CollectionBeforeChangeHook = ({
  context,
  data,
  operation,
  originalDoc,
  req,
}) => {
  if (context?.skipReservationHooks) {
    return data
  }
  if (operation !== 'create' && operation !== 'update') {
    return data
  }

  // On update the customer-XOR-guest rule runs on the MERGED document: a
  // customer allowed to edit their own row could otherwise attach `guest`
  // data and turn an attributed booking into a customer-plus-guest hybrid.
  const source =
    operation === 'update'
      ? mergeReservationData(
          data as Record<string, unknown>,
          originalDoc as Record<string, unknown> | undefined,
        )
      : (data as Record<string, unknown>)
  const customer = source.customer
  const guest = source.guest as GuestData | undefined
  const hasCustomer = customer != null && customer !== ''
  const hasGuest =
    guest != null && (Boolean(guest.name) || Boolean(guest.email) || Boolean(guest.phone))

  if (!hasCustomer && !hasGuest) {
    throw new ValidationError({
      errors: [
        {
          message: (req.t as PluginT)('reservation:errorGuestOrCustomerRequired'),
          path: 'customer',
        },
      ],
    })
  }

  if (hasCustomer && hasGuest) {
    throw new ValidationError({
      errors: [
        {
          message: (req.t as PluginT)('reservation:errorGuestAndCustomer'),
          path: 'guest',
        },
      ],
    })
  }

  if (hasCustomer || operation === 'update') {
    return data
  }

  // Guest path
  if (!guest?.name) {
    throw new ValidationError({
      errors: [
        { message: (req.t as PluginT)('reservation:errorGuestNameRequired'), path: 'guest.name' },
      ],
    })
  }
  if (!guest.email && !guest.phone) {
    throw new ValidationError({
      errors: [
        {
          message: (req.t as PluginT)('reservation:errorGuestContactRequired'),
          path: 'guest.email',
        },
      ],
    })
  }

  // Service-level guest permissions are checked against the planner's
  // complete catalog in prepareReservationPlan.
  // Always server-generate the cancellation token the host project delivers
  // to the guest — never honor a caller-supplied value (it's a secret).
  data.cancellationToken = randomUUID()

  return data
}
