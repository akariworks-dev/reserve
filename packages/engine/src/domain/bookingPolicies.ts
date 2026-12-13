import { ReservationError } from '@akariworks/reserve-contracts'

export class PolicyFailure extends Error {
  constructor(
    readonly policy: string,
    options?: ErrorOptions,
  ) {
    super('Booking policy failed', options)
  }
}

export class HoldCutoffFailure extends ReservationError {
  constructor(
    readonly policy: string,
    options: ErrorOptions,
  ) {
    super('invalid_hold_cutoff', 503)
    Object.defineProperty(this, 'cause', { value: options.cause })
  }
}

// Never await host code while checking a plan or holding transaction locks.
export function runPolicy<T extends boolean | number>(
  code: string | undefined,
  run: () => T,
  valid: (value: T) => boolean,
  Failure: typeof PolicyFailure | typeof HoldCutoffFailure = PolicyFailure,
): T {
  try {
    const value = run()
    if (valid(value)) return value
    // Also handle thenables and promises from another realm.
    if (typeof value === 'object' || typeof value === 'function') {
      void Promise.resolve(value).catch(() => {})
    }
    throw new TypeError('Invalid synchronous policy result')
  } catch (cause) {
    if (!code) throw cause
    throw new Failure(code, { cause })
  }
}

export function allowsPolicy(code: string | undefined, run: () => boolean) {
  return runPolicy(code, run, (value) => typeof value === 'boolean')
}
