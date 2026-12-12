import type { Payload } from 'payload'

import { randomUUID } from 'node:crypto'

import type { DispatchOptions } from '../../application/dispatchReservationEvents.js'

import { dispatchEvents } from '../../application/dispatchReservationEvents.js'
import { deliverWithPromise } from '../../integrations/delivery.js'
import { measure } from '../../integrations/telemetry.js'
import { outboxStore } from './outbox.js'

export async function dispatchReservationEvents(payload: Payload, options: DispatchOptions) {
  const done = measure(options.telemetry, 'dispatch')
  try {
    const result = await dispatchEvents(
      outboxStore(payload, options.slug ?? 'reservation-outbox'),
      options,
      randomUUID,
      deliverWithPromise,
    )
    done(200, result)
    return result
  } catch (error) {
    done(500)
    throw error
  }
}
