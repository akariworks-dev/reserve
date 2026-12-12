import type { PayloadRequest } from 'payload'

import type { ResolvedReservationPluginConfig } from '../../types.js'

import { callerMayUseTenant } from '../../utilities/tenantTimezone.js'
import { isPrivilegedUser } from '../../utilities/userRoles.js'

type BookingData = Record<string, unknown>

/** Both HTTP versions use the same policy. The Local API write is privileged,
 * so an explicit tenant needs a membership probe even for staff. */
export async function prepareBooking(
  config: ResolvedReservationPluginConfig,
  req: PayloadRequest,
  input: BookingData,
) {
  const data = { ...input }
  const privileged = isPrivilegedUser(req.user, config)
  const holdToken = typeof data.holdToken === 'string' ? data.holdToken : undefined
  delete data.holdToken
  delete data.cancellationToken
  if (!privileged) {
    if (req.user) {
      data.customer = req.user.id
    } else if (data.customer != null) {
      return null
    }
  }
  if (req.user && !(await callerMayUseTenant({ config, data, req }))) {
    return null
  }

  return async () => {
    // Hooks may mutate a document, including its items. Retry the original
    // request and keep hold credentials local to this create.
    const context = req.context
    try {
      return (await req.payload.create({
        collection: config.slugs.reservations,
        context: { publicBooking: !privileged, ...(holdToken ? { holdToken } : {}) },
        data: structuredClone(data),
        depth: 0,
        overrideAccess: true,
        req,
      })) as Record<string, unknown>
    } finally {
      req.context = context
    }
  }
}
