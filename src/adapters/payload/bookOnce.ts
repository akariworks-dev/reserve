import type { PayloadRequest } from 'payload'

import { createHash, createHmac } from 'node:crypto'

import type { BookingCommand } from '../../contracts.js'
import type { BookingScope, ResolvedReservationPluginConfig } from '../../types.js'

import { executeBooking } from '../../application/bookOnce.js'
import { receiptFor } from '../../domain/bookingCommand.js'
import { retryOnWriteConflict } from '../../utilities/retryOnWriteConflict.js'
import { collectionHasTenantField } from '../../utilities/tenantFilter.js'
import { commandStore, CommandTransactionRequired } from './commandStore.js'
import { prepareBooking } from './createBooking.js'
export class CommandDenied extends Error {}

function commandActor(req: PayloadRequest, scope: BookingScope) {
  if (req.user) {
    return ['user', req.user.collection, String(req.user.id)]
  }
  if (typeof scope.guestSession !== 'string' || !scope.guestSession.trim()) {
    throw new CommandDenied()
  }
  return ['guest', scope.guestSession]
}

export async function bookOnce(
  config: ResolvedReservationPluginConfig,
  req: PayloadRequest,
  booking: BookingCommand,
  key: string,
) {
  const commands = config.bookingCommands
  if (!commands || req.transactionID != null) {
    throw new CommandTransactionRequired()
  }
  const scope = await commands.authorize({ booking: structuredClone(booking), req })
  if (!scope || typeof scope.scope !== 'string' || !scope.scope.trim()) {
    throw new CommandDenied()
  }
  const actor = commandActor(req, scope)
  const { tenantField } = config.multiTenant
  const collection = req.payload.collections[config.slugs.reservations].config
  const scoped = collectionHasTenantField(collection, tenantField)
  const tenants = scope.tenant === undefined ? [] : [scope.tenant].flat()
  if (
    scoped !== Boolean(tenants.length) ||
    tenants.some((id) => !(typeof id === 'string' && id.trim()) && !Number.isSafeInteger(id))
  ) {
    throw new CommandDenied()
  }

  const create = await prepareBooking(config, req, {
    ...booking,
    ...(scoped && { [tenantField]: scope.tenant }),
  })
  if (!create) {
    throw new CommandDenied()
  }

  // The key stays stable across secret rotation. A changed secret makes an
  // old intent fail closed as a conflict, never as a fresh booking.
  const keyDigest = createHash('sha256')
    .update(JSON.stringify(['book/v2', scope.scope, tenants.map(String).sort(), actor, key]))
    .digest('hex')
  const intentDigest = createHmac('sha256', req.payload.secret)
    .update(JSON.stringify(booking))
    .digest('hex')

  const store = commandStore(req, commands.slug)
  return executeBooking({
    intentDigest,
    keyDigest,
    reservations: { create: async () => receiptFor(await create()) },
    store,
    transact: (attempt) => retryOnWriteConflict(attempt, { db: req.payload.db, req }),
  })
}
