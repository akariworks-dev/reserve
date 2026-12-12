import type { ReservationStage } from '../contracts.js'

/** One actual allocation, including required pools. IDs are canonical strings
 * so HTTP query parameters and numeric database keys compare identically. */
export type PolicyAllocation = Readonly<{
  endTime: string
  guestCount: number
  resource: string
  service: string
  startTime: string
}>
export type BookingPolicyContext = Readonly<{
  allocations: readonly PolicyAllocation[]
  nowMs: number
  timeZone: string
}>

/** Synchronous, deterministic filters. A host policy may veto a plan but
 * cannot rewrite it or override the engine's validation. */
export type BookingPolicy = Readonly<{
  allows: (context: BookingPolicyContext) => boolean
  code: string
}>

export function preparePolicies(policies: readonly BookingPolicy[]): readonly BookingPolicy[] {
  const codes = new Set<string>()
  return Object.freeze(
    policies.map(({ allows, code }) => {
      if (typeof code !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/.test(code) || codes.has(code)) {
        throw new Error('bookingPolicies requires unique lowercase policy codes')
      }
      if (typeof allows !== 'function') {
        throw new Error('A booking policy requires an allows function')
      }
      codes.add(code)
      return Object.freeze({ allows, code })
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

export function deniedBy(
  policies: readonly BookingPolicy[],
  lines: readonly Required<ReservationStage>[],
  timeZone: string,
  nowMs: number,
): string | undefined {
  if (!policies.length) {
    return
  }
  const allocations = Object.freeze(
    lines.map(({ endTime, guestCount, resource, service, startTime }) =>
      Object.freeze({
        endTime: new Date(endTime).toISOString(),
        guestCount,
        resource: String(resource),
        service: String(service),
        startTime: new Date(startTime).toISOString(),
      }),
    ),
  )
  const context = Object.freeze({ allocations, nowMs, timeZone })
  for (const { allows, code } of policies) {
    try {
      const result: unknown = allows(context)
      if (result === false) {
        return code
      }
      if (result !== true) {
        // JavaScript hosts can accidentally return a rejected Promise. Never
        // interpret an unresolved or malformed decision as permission.
        if (result instanceof Promise) {
          void result.catch(() => undefined)
        }
        throw new TypeError('Booking policies must return a synchronous boolean')
      }
    } catch (cause) {
      throw new PolicyFailure(code, { cause })
    }
  }
}

/** Enforce a minimum lead time and optional rolling horizon on every stage. */
export function bookingWindow({
  maximumAdvanceMinutes,
  minimumNoticeMinutes = 0,
}: {
  maximumAdvanceMinutes?: number
  minimumNoticeMinutes?: number
}): BookingPolicy {
  if (
    !Number.isSafeInteger(minimumNoticeMinutes) ||
    minimumNoticeMinutes < 0 ||
    (maximumAdvanceMinutes !== undefined &&
      (!Number.isSafeInteger(maximumAdvanceMinutes) ||
        maximumAdvanceMinutes < minimumNoticeMinutes))
  ) {
    throw new RangeError('Invalid booking window in minutes')
  }
  return {
    allows: ({ allocations, nowMs }) =>
      allocations.every(({ startTime }) => {
        const minutes = (Date.parse(startTime) - nowMs) / 60000
        return (
          minutes >= minimumNoticeMinutes &&
          (maximumAdvanceMinutes === undefined || minutes <= maximumAdvanceMinutes)
        )
      }),
    code: 'booking_window',
  }
}
