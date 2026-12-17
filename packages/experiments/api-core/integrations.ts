import { createSingleFlight } from '@akariworks/single-flight'
import { createSubscription } from '@akariworks/subscription'
import type { ReserveObservation, ReserveObserver } from '@akariworks/reserve'

// One instance per credential and generation. The host must bound the loader.
export function shareToken(load: () => Promise<string>) {
  return createSingleFlight(load).run
}

// A listener can return a rejected promise even with a void callback type.
// Subscription already isolates synchronous throws until all listeners have run.
// Reserve catches the final synchronous error at the observer boundary.
export function diagnostics() {
  const events = createSubscription<ReserveObservation>()
  return {
    observe: events.emit,
    subscribe(listener: ReserveObserver) {
      return events.subscribe(event => { void Promise.resolve(listener(event)).catch(() => {}) })
    },
  }
}
