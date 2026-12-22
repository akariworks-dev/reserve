import { allowsPolicy } from './domain/bookingPolicies.js'
import type { NormalizedStep } from '@akariworks/reserve-contracts'
import type { BookingPolicy, PolicyAllocation } from './extensions.js'

// A selection has no clock, other steps or caller-controlled correlation ID.
// A veto must apply to every possible time and completion of this group.
export function selectionDenial(
  policies: readonly BookingPolicy[],
  index: number,
  serviceId: string,
  resourceIds: readonly string[],
) {
  let selection
  for (const { code, allowsSelection } of policies) {
    if (!allowsSelection) continue
    selection ??= Object.freeze({ index, serviceId, resourceIds: Object.freeze([...resourceIds]) })
    const group = selection
    if (!allowsPolicy(code, () => allowsSelection(group))) return code
  }
}

// Resolve implicit ends before policies run, including on exact checks and direct writes.
export function deniedBy(
  policies: readonly BookingPolicy[],
  lines: PolicyAllocation[],
  planSteps: NormalizedStep[],
  timeZone: string,
  nowMs: number,
) {
  for (const [index, step] of planSteps.entries()) {
    const denied = selectionDenial(policies, index, step.serviceId, step.resourceIds)
    if (denied) return denied
  }
  const allocations = Object.freeze(lines.map((line) => Object.freeze(line)))
  const byStep = new Map(lines.map((line) => [line.stepId, line]))
  const steps = Object.freeze(
    planSteps.map((step) => {
      const { startMs, endMs, endTime } = byStep.get(step.id)!
      return Object.freeze({
        ...step,
        startMs,
        endMs,
        endTime,
        resourceIds: Object.freeze([...step.resourceIds]),
      })
    }),
  )
  const context = Object.freeze({ steps, allocations, nowMs, timeZone })
  for (const { code, allows } of policies) {
    if (!allowsPolicy(code, () => allows(context))) return code
  }
}
