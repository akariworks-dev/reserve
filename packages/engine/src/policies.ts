import { PolicyFailure } from './domain/bookingPolicies.js'
import type { Allocation } from './plan.js'
import type { NormalizedStep } from './input.js'

export type BookingPolicy = Readonly<{
  code: string
  /** Exclusive conversion cutoff for a newly held plan. */
  holdUntil?: (firstStartMs: number) => number
  allows: (
    context: Readonly<{
      steps: readonly Readonly<
        Omit<NormalizedStep, 'resourceIds'> & { resourceIds: readonly string[] }
      >[]
      allocations: readonly Readonly<Allocation>[]
      nowMs: number
      timeZone: string
    }>,
  ) => boolean
}>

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
