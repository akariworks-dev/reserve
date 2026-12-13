import type { BookingPolicy } from '../policies.js'

export function preparePolicies(policies: readonly BookingPolicy[]): readonly BookingPolicy[] {
  const codes = new Set<string>()
  return Object.freeze(
    policies.map(({ allows, code, holdUntil }) => {
      if (typeof code !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/.test(code) || codes.has(code)) {
        throw new Error('bookingPolicies requires unique lowercase policy codes')
      }
      if (
        typeof allows !== 'function' ||
        (holdUntil !== undefined && typeof holdUntil !== 'function')
      ) {
        throw new Error('A booking policy requires an allows function')
      }
      codes.add(code)
      return Object.freeze({ allows, code, holdUntil })
    }),
  )
}

export class PolicyFailure extends Error {
  constructor(
    readonly policy: string,
    options?: ErrorOptions,
  ) {
    super('Booking policy failed', options)
  }
}
