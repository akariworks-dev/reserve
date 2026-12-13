import { instant, type NormalizedPlan } from '@reserve/contracts'
export {
  fields,
  id,
  instant,
  normalizePlan,
  requireThat,
  ReservationError,
} from '@reserve/contracts'
export type { NormalizedPlan, NormalizedStep } from '@reserve/contracts'

export function shiftPlan(plan: NormalizedPlan, startTime: string): NormalizedPlan {
  const delta = Date.parse(startTime) - Math.min(...plan.steps.map((s) => Date.parse(s.startTime)))
  const shift = (at: string) => instant(new Date(Date.parse(at) + delta).toISOString())
  return {
    ...plan,
    steps: plan.steps.map((step) => ({
      ...step,
      startTime: shift(step.startTime),
      ...(step.endTime ? { endTime: shift(step.endTime) } : {}),
    })),
  }
}
