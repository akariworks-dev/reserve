import { capacityProfile, type Occupancy } from './domain/capacity.js'
import { requireThat } from '@akariworks/reserve-contracts'

export type CapacityConflict = { resource: string; quantity: number; peak: number }
type Busy = { resource: string; blockedStart: number; blockedEnd: number; units: number }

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
    if (!entries || row.blockedEnd <= now) continue
    requireThat(
      Number.isSafeInteger(row.units) &&
        row.units > 0 &&
        Number.isFinite(new Date(row.blockedStart).getTime()) &&
        Number.isFinite(new Date(row.blockedEnd).getTime()) &&
        row.blockedStart < row.blockedEnd,
      'invalid_occupancy',
      503,
    )
    entries.push({
      units: row.units,
      blockedStart: new Date(row.blockedStart),
      blockedEnd: new Date(row.blockedEnd),
    })
  }
  const conflicts: CapacityConflict[] = []
  for (const { id, quantity } of resources) {
    const peak = capacityProfile(groups.get(id)!)(new Date(now), new Date(8640000000000000))
    if (peak > quantity) conflicts.push({ resource: id, quantity, peak })
  }
  return conflicts
}
