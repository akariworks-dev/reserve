import { activeOccupancy } from './domain/claimStatus.js'
import { capacityProfile, type Occupancy } from './domain/capacity.js'
import type { Busy } from './types.js'

export type CapacityConflict = { resource: string; quantity: number; peak: number }

// Only future load on affected resources matters. The units of a previously
// committed claim do not change when the capacity mode of a resource changes.
export function capacityConflicts(
  resources: { id: string; quantity: number }[],
  rows: Busy[],
  now: number,
): CapacityConflict[] {
  const groups = new Map(resources.map(({ id }) => [id, [] as Occupancy[]]))
  for (const row of rows) {
    const entries = groups.get(row.resource)
    if (!entries || row.blockedEnd <= now || !activeOccupancy(row, now)) continue
    entries.push(row)
  }
  const conflicts: CapacityConflict[] = []
  for (const { id, quantity } of resources) {
    const peak = capacityProfile(groups.get(id)!)(new Date(now).getTime(), 8_640_000_000_000_000)
    if (peak > quantity) conflicts.push({ resource: id, quantity, peak })
  }
  return conflicts
}
