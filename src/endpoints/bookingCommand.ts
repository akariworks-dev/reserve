import type { Endpoint } from 'payload'

import type { ResolvedReservationPluginConfig } from '../types.js'

import { bookOnce, CommandDenied } from '../adapters/payload/bookOnce.js'
import { CommandTransactionRequired } from '../adapters/payload/commandStore.js'
import { HoldUnavailable } from '../adapters/payload/consumeHold.js'
import { CommandConflict } from '../application/bookOnce.js'
import { decodeBookingCommand, InvalidBookingCommand } from '../domain/bookingCommand.js'
import { isTransientWriteConflict } from '../utilities/retryOnWriteConflict.js'

function failure(status: number, error: string, retryable = false) {
  return Response.json({ error, retryable }, { status })
}

export function createBookingCommandEndpoint(config: ResolvedReservationPluginConfig): Endpoint {
  return {
    handler: async (req) => {
      const key = req.headers.get('Idempotency-Key')
      if (!key || !/^[\w.:-]{1,128}$/.test(key)) {
        return failure(400, 'invalid_idempotency_key')
      }
      let booking
      try {
        booking = decodeBookingCommand(await req.json?.(), config.maxPublicItems)
      } catch (error) {
        if (error instanceof SyntaxError || error instanceof InvalidBookingCommand) {
          return failure(400, 'invalid_booking')
        }
        throw error
      }
      if (booking.holdToken && !config.slotHolds.enabled) {
        return failure(400, 'holds_disabled')
      }
      try {
        const { receipt, replayed } = await bookOnce(config, req, booking, key)
        return Response.json(receipt, {
          headers: { 'Cache-Control': 'no-store', 'Idempotency-Replayed': String(replayed) },
          status: replayed ? 200 : 201,
        })
      } catch (error) {
        if (error instanceof CommandDenied) {
          return failure(403, 'booking_forbidden')
        }
        if (error instanceof CommandConflict) {
          return failure(409, 'idempotency_conflict')
        }
        if (error instanceof CommandTransactionRequired) {
          return failure(503, 'transaction_required')
        }
        if (error instanceof HoldUnavailable) {
          return failure(409, 'hold_unavailable')
        }
        if (isTransientWriteConflict(error)) {
          return failure(409, 'write_conflict', true)
        }
        throw error
      }
    },
    method: 'post',
    path: '/reserve/v2/book',
  }
}
