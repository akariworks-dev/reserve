import type { OfferRequest, OfferResponse, OfferSlot } from '../api.js'
import type { EmptyReason } from '../contracts.js'

export type OfferSnapshot<Event> =
  | { error: unknown; status: 'error' }
  | { events: readonly Event[]; reason?: EmptyReason; status: 'ready' }
  | { status: 'idle' | 'loading' }

export type OfferSource<Event> = {
  clear: () => void
  getSnapshot: () => OfferSnapshot<Event>
  load: (query: OfferRequest) => Promise<void>
  subscribe: (listener: () => void) => () => void
}

export type OfferReader = {
  availability: (query: OfferRequest, signal?: AbortSignal) => Promise<OfferResponse>
}

/** Framework-neutral store for external calendars. Superseded reads cannot
 * overwrite the current snapshot even if a transport ignores cancellation.
 * A source only reads availability. Claiming a slot always requires a user action. */
export function createOfferSource<Event>(
  api: OfferReader,
  mapSlot: (slot: OfferSlot, query: Readonly<OfferRequest>) => Event,
): OfferSource<Event> {
  const listeners = new Set<() => void>()
  let active: AbortController | undefined
  let snapshot: OfferSnapshot<Event> = { status: 'idle' }
  const publish = (next: OfferSnapshot<Event>) => {
    snapshot = next
    for (const listener of listeners) {
      listener()
    }
  }
  return {
    clear() {
      active?.abort()
      active = undefined
      publish({ status: 'idle' })
    },
    getSnapshot: () => snapshot,
    async load(query) {
      active?.abort()
      const current = new AbortController()
      active = current
      const input = { ...query, ...(query.resources && { resources: [...query.resources] }) }
      publish({ status: 'loading' })
      let next: OfferSnapshot<Event>
      try {
        const { reason, slots } = await api.availability(input, current.signal)
        if (current !== active) {
          return
        }
        const events = slots.map((slot) => mapSlot(slot, input))
        next = { events, reason, status: 'ready' }
      } catch (error) {
        next = { error, status: 'error' }
      }
      if (current === active) {
        active = undefined
        publish(next)
      }
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}
