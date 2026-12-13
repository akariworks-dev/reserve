import type { EventConsumer, ReservationEvent } from './types.js'
import { id, requireThat } from '@reserve/contracts'

// Called by a host worker with a committed outbox row. A failed delivery
// leaves the row pending. A retry uses the same key for each consumer.
export function createEventDispatcher(consumers: readonly EventConsumer[]) {
  const names = new Set()
  requireThat(Array.isArray(consumers) && consumers.length > 0, 'invalid_consumers')
  const handlers = consumers.map(({ name, deliver }) => {
    id(name)
    requireThat(!names.has(name) && typeof deliver === 'function', 'invalid_consumer')
    names.add(name)
    return { name, deliver }
  })
  return async function dispatch({
    scope,
    event,
    signal,
  }: {
    scope: string
    event: ReservationEvent
    signal?: AbortSignal
  }) {
    id(scope)
    id(event.eventId)
    const snapshot = Object.freeze({ ...event })
    for (const { name, deliver } of handlers) {
      signal?.throwIfAborted()
      await deliver(snapshot, {
        scope,
        signal,
        deliveryId: JSON.stringify([scope, snapshot.eventId, name]),
      })
    }
  }
}
