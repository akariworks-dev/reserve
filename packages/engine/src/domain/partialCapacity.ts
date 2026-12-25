import type { PlannedLine } from '../plan.js'
import type { Resource } from '../types.js'
import { exceedsCapacity, unitsFor, type capacityProfile, type Occupancy } from './capacity.js'

// Each candidate has already passed individual schedule and capacity checks.
// Only overlapping allocations on the same resource can invalidate a prefix.
export function partialCapacity(
  resources: Map<string, Resource>,
  profiles: Map<string, ReturnType<typeof capacityProfile>>,
) {
  const active = new Map<string, Occupancy[]>()

  function pop(lines: PlannedLine[], count = lines.length) {
    for (let i = count - 1; i >= 0; i--) active.get(lines[i].resource)!.pop()
  }

  function tryPush(lines: PlannedLine[]) {
    for (let i = 0; i < lines.length; i++) {
      const { resource, blockedStart, blockedEnd, guestCount } = lines[i]
      const { capacityMode, quantity } = resources.get(resource)!
      const demand = active.getOrInsertComputed(resource, () => [])
      const overlaps = demand.some(row => row.blockedStart < blockedEnd && blockedStart < row.blockedEnd)
      demand.push({ blockedStart, blockedEnd, units: unitsFor(capacityMode, guestCount) })
      if (overlaps && exceedsCapacity(demand, quantity, profiles.get(resource))) {
        pop(lines, i + 1)
        return false
      }
    }
    return true
  }
  return { tryPush, pop }
}
