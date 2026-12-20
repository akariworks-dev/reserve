import { createSingleFlight } from '@akariworks/single-flight'
import { createSubscription } from '@akariworks/subscription'
import type { ReserveObservation, ReserveObserver } from '@akariworks/reserve'

// One instance per credential generation. A caller's deadline cannot abort
// another caller's refresh. The host must pass this signal to its OAuth client.
export function shareToken(load: (signal: AbortSignal) => Promise<string>, timeoutMs = 5000) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647) {
    throw new RangeError('Invalid token timeout')
  }
  return createSingleFlight(() => load(AbortSignal.timeout(timeoutMs))).run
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

// Observe the entire host call including pool acquisition and commit. A rejected
// call can have an unknown commit outcome after a lost connection.
type TransactionSample = Readonly<{ outcome: 'resolved' | 'rejected'; durationMs: number }>
export async function measureTransaction<T>(work: () => Promise<T>, record: (sample: TransactionSample) => void) {
  const started = performance.now()
  let outcome: TransactionSample['outcome'] = 'rejected'
  try {
    const result = await work()
    outcome = 'resolved'
    return result
  } finally {
    const sample = Object.freeze({ outcome, durationMs: performance.now() - started })
    void Promise.resolve().then(() => record(sample)).catch(() => {})
  }
}
