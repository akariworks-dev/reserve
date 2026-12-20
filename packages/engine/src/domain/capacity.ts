import { requireThat } from '@akariworks/reserve-contracts'
import type { Busy } from '../types.js'
import type { CapacityMode } from './model.js'

/** Half-open epoch millisecond interval including buffers. */
export type Occupancy = { blockedEnd: number; blockedStart: number; units: number }

// Recheck storage rows at decision time, including cached or custom readers.
export function activeOccupancy(row: Busy, now: number) {
  requireThat(row && (row.expiresAt == null || Number.isSafeInteger(row.expiresAt)), 'invalid_occupancy', 503)
  if (row.expiresAt != null && row.expiresAt <= now) return false
  requireThat(
    Number.isSafeInteger(row.units) && row.units > 0 &&
      Number.isFinite(row.blockedStart) && Number.isFinite(row.blockedEnd) &&
      row.blockedStart >= -8_640_000_000_000_000 && row.blockedEnd <= 8_640_000_000_000_000 &&
      Math.trunc(row.blockedStart) < Math.trunc(row.blockedEnd),
    'invalid_occupancy',
    503,
  )
  return true
}

export function unitsFor(mode: CapacityMode, guests: number): number {
  return mode === 'per-guest' ? guests : 1
}

/**
 * Summing deltas at a timestamp releases departures
 * before counting arrivals, with no transient peak at a touching boundary.
 */
function capacityLevels(occupancies: readonly Occupancy[]) {
  const changes = new Map<number, number>()
  for (const { blockedEnd, blockedStart, units } of occupancies) {
    // Preserve Date time clipping for rows supplied by custom storage.
    const start = Math.trunc(blockedStart)
    const end = Math.trunc(blockedEnd)
    if (!(start < end) || start < -8_640_000_000_000_000 || end > 8_640_000_000_000_000) {
      continue
    }
    changes.set(start, (changes.get(start) ?? 0) + units)
    changes.set(end, (changes.get(end) ?? 0) - units)
  }
  const times = [...changes.keys()].sort((a, b) => a - b)
  let current = 0
  const levels = times.map((time) => {
    current += changes.get(time)!
    return current
  })
  return { times, levels }
}

export function capacityProfile(occupancies: readonly Occupancy[]) {
  const { times, levels } = capacityLevels(occupancies)
  return (start: number, end: number): number => {
    if (!(start < end)) {
      return 0
    }
    let lo = 0
    let hi = times.length
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2)
      if (times[mid] <= start) {
        lo = mid + 1
      } else {
        hi = mid
      }
    }
    let peak = levels[lo - 1] ?? 0
    for (let i = lo; i < times.length && times[i] < end; i++) {
      peak = Math.max(peak, levels[i])
    }
    return peak
  }
}

// Between consecutive demand changes the proposed load is constant. Query
// the existing profile only there, so unrelated overloads in gaps are ignored.
export function exceedsCapacity(
  entries: readonly Occupancy[],
  quantity: number,
  occupied?: ReturnType<typeof capacityProfile>,
) {
  if (entries.length === 1) {
    const { blockedStart, blockedEnd, units } = entries[0]
    return units + (occupied?.(blockedStart, blockedEnd) ?? 0) > quantity
  }
  const { times, levels } = capacityLevels(entries)
  for (let i = 0; i + 1 < times.length; i++) {
    if (!levels[i]) continue
    const used = occupied?.(times[i], times[i + 1]) ?? 0
    if (levels[i] + used > quantity) return true
  }
  return false
}
