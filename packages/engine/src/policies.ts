import { allowsPolicy } from './domain/bookingPolicies.js'
import type { Allocation } from './plan.js'
import type { NormalizedStep } from '@akariworks/reserve-contracts'
import type { BookingPolicy } from './extensions.js'

// Resolve implicit ends before policies run, including on exact checks and direct writes.
export function deniedBy(
  policies: readonly BookingPolicy[],
  lines: Allocation[],
  planSteps: NormalizedStep[],
  timeZone: string,
  nowMs: number,
) {
  const allocations = Object.freeze(lines.map((line) => Object.freeze(line)))
  const ends = new Map(lines.map((line) => [line.stepId, line.endTime]))
  const steps = Object.freeze(
    planSteps.map((step) =>
      Object.freeze({
        ...step,
        endTime: ends.get(step.id),
        resourceIds: Object.freeze([...step.resourceIds]),
      }),
    ),
  )
  const context = Object.freeze({ steps, allocations, nowMs, timeZone })
  for (const { code, allows } of policies) {
    if (!allowsPolicy(code, () => allows(context))) return code
  }
}
