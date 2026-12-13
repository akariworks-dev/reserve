import type { EventConsumer, ReservationEvent, ReserveOptions, Storage } from './types.js'
import { id, requireThat } from '@reserve/contracts'

type WorkerOptions = Pick<ReserveOptions, 'storage' | 'clock' | 'delivery'>

// Storage is required for durable dispatch. Keep the low-level, stateless
// dispatcher available for hosts with their own delivery journal.
export function createEventDispatcher(consumers: readonly EventConsumer[], worker?: WorkerOptions) {
  const names = new Set()
  requireThat(Array.isArray(consumers) && consumers.length > 0, 'invalid_consumers')
  const handlers = consumers.map(({ name, deliver }) => {
    id(name)
    requireThat(!names.has(name) && typeof deliver === 'function', 'invalid_consumer')
    names.add(name)
    return { name, deliver }
  })
  const { leaseMs = 30000, retryMs = 0 } = worker?.delivery ?? {}
  requireThat(
    Number.isSafeInteger(leaseMs) && leaseMs > 0 && Number.isSafeInteger(retryMs) && retryMs >= 0,
    'invalid_delivery',
  )
  const clock = worker?.clock ?? Date.now
  function time(offset = 0) {
    const now = clock() + offset
    requireThat(Number.isSafeInteger(now), 'invalid_clock')
    return now
  }

  async function attempt(
    store: Storage,
    eventId: string,
    key: string,
    send: (event: ReservationEvent) => Promise<void> | void,
  ) {
    const token = globalThis.crypto.randomUUID()
    const event = await store.transaction(async (tx) => {
      await tx.lockKey('delivery', key)
      const state = await tx.delivery(key)
      if (state?.status === 'delivered') return
      const row = await tx.event(eventId)
      requireThat(row && row.eventId === eventId, 'event_not_found', 404)
      const now = time()
      requireThat(state?.status !== 'leased' || state.until <= now, 'delivery_in_progress', 409)
      requireThat(state?.status !== 'retry' || state.after <= now, 'retry_later', 409)
      await tx.setDelivery(key, { status: 'leased', token, until: time(leaseMs) })
      return row
    })
    if (!event) return
    async function finish(success: boolean) {
      await store.transaction(async (tx) => {
        await tx.lockKey('delivery', key)
        const state = await tx.delivery(key)
        requireThat(state?.status === 'leased' && state.token === token, 'delivery_lease_lost', 409)
        await tx.setDelivery(
          key,
          success
            ? { status: 'delivered', deliveredAt: time() }
            : { status: 'retry', after: time(retryMs) },
        )
      })
    }
    // Never call external code with a DB transaction open.
    try {
      await send(Object.freeze({ ...event }))
    } catch (error) {
      await finish(false)
      throw error
    }
    await finish(true)
  }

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
    const eventId = id(event.eventId)
    const store = worker?.storage(scope)
    requireThat(!worker || (store && !store.joined), 'independent_storage_required', 503)
    const snapshot = Object.freeze({ ...event })
    const errors: unknown[] = []
    for (const { name, deliver } of handlers) {
      signal?.throwIfAborted()
      const deliveryId = JSON.stringify([scope, eventId, name])
      const send = (row: ReservationEvent) => deliver(row, { scope, signal, deliveryId })
      try {
        if (store) await attempt(store, eventId, deliveryId, send)
        else await send(snapshot)
      } catch (error) {
        errors.push(error)
      }
    }
    if (errors.length === 1) throw errors[0]
    if (errors.length) throw new AggregateError(errors, 'Delivery failed')
  }
}
