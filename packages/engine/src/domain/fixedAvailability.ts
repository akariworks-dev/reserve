import type { NormalizedStep } from '@akariworks/reserve-contracts'
import { capacityProfile, unitsFor } from './capacity.js'
import type { PolicyAllocation } from '../extensions.js'
import { serviceBuffers, type PlannedLine, type Service } from '../plan.js'
import { eligible } from './resourceEligibility.js'
import type { Options, Resource } from '../types.js'
import type { Interval } from '../utilities/slotUtils.js'

export type Verdict = 'available' | 'unavailable' | 'shared-capacity-exceeded'

type Context = {
  definition: Options['definition']
  resources: Map<string, Resource>
  profiles: Map<string, ReturnType<typeof capacityProfile>>
  ownerLimitReached: boolean
  earliest: number
  hasPolicies: boolean
  allocate: (line: PlannedLine) => PlannedLine & { units: number }
  policyIssue: (lines: PolicyAllocation[], steps: NormalizedStep[]) => { reason: string } | null
}

// Fixed candidates already lie on the intersection of all required shifts.
export function fixedAvailability(
  context: Context, lines: PlannedLine[], service: Service, step: NormalizedStep, preferShared: boolean,
): (slot: Interval) => Verdict {
  const { definition, resources, profiles, ownerLimitReached, earliest, hasPolicies, allocate, policyIssue } = context
  // A one-step fixed template has constant selection and duration.
  if (
    ownerLimitReached ||
    (definition && !definition.matches({ steps: [step] }, lines))
  )
    return () => 'unavailable'
  const occupied: {
    peak: ReturnType<typeof capacityProfile>
    remainingCapacity: number
    shared: boolean
  }[] = []
  for (const line of lines) {
    const resource = resources.get(line.resource)
    if (!eligible(resource, line, service)) return () => 'unavailable'
    const remainingCapacity = resource.quantity - unitsFor(resource.capacityMode, line.guestCount)
    if (remainingCapacity < 0) return () => 'unavailable'
    const peak = profiles.get(line.resource)
    if (peak) occupied.push({
      peak, remainingCapacity, shared: preferShared && service.requiredResources.includes(line.resource),
    })
  }
  // A shared failure settles this start for every remaining alternative.
  if (preferShared) occupied.sort((a, b) => Number(b.shared) - Number(a.shared))
  const { before, after } = serviceBuffers(service)
  const template = hasPolicies ? lines.map(allocate) : []
  return ({ start, end }: { start: Date; end: Date }) => {
    if (start.getTime() < earliest) return 'unavailable'
    const blockedStart = start.getTime() - before
    const blockedEnd = end.getTime() + after
    for (const { peak, remainingCapacity, shared } of occupied) {
      if (peak(blockedStart, blockedEnd) > remainingCapacity) {
        return shared ? 'shared-capacity-exceeded' : 'unavailable'
      }
    }
    if (!hasPolicies) return 'available'
    const startTime = start.toISOString()
    const endTime = end.toISOString()
    const allocations = template.map((line) => ({
      ...line,
      startTime,
      endTime,
      startMs: start.getTime(),
      endMs: end.getTime(),
      blockedStart,
      blockedEnd,
    }))
    return policyIssue(allocations, [{ ...step, startTime, endTime }]) ? 'unavailable' : 'available'
  }
}
