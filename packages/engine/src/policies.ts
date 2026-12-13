import { PolicyFailure } from './domain/bookingPolicies.js'
import type { Allocation } from './plan.js'

export type BookingPolicy = Readonly<{
  code: string
  allows: (context: Readonly<{
    allocations: readonly Readonly<Allocation>[]
    nowMs: number
    timeZone: string
  }>) => boolean
}>

// Only pass fresh, immutable allocation facts. All values are primitives.
export function deniedBy(policies: readonly BookingPolicy[], lines: Allocation[], timeZone: string, nowMs: number) {
  const allocations = Object.freeze(lines.map(line => Object.freeze(line)))
  const context = Object.freeze({ allocations, nowMs, timeZone })
  for (const { code, allows } of policies) {
    try {
      const result: unknown = allows(context)
      if (result === false) return code
      if (result instanceof Promise) void result.catch(() => {})
      if (result !== true) throw new TypeError('Booking policies must return a synchronous boolean')
    } catch (cause) {
      throw new PolicyFailure(code, { cause })
    }
  }
}
