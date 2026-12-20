import type { CapacityMode } from './model.js'

/** An occupied interval with buffers included. */
export type Occupancy = { blockedEnd: Date; blockedStart: Date; units: number }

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
    const start = blockedStart.getTime()
    const end = blockedEnd.getTime()
    if (!(start < end)) {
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
  return (start: Date, end: Date): number => {
    if (!(start < end)) {
      return 0
    }
    let lo = 0
    let hi = times.length
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2)
      if (times[mid] <= start.getTime()) {
        lo = mid + 1
      } else {
        hi = mid
      }
    }
    let peak = levels[lo - 1] ?? 0
    for (let i = lo; i < times.length && times[i] < end.getTime(); i++) {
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
    const used = occupied?.(new Date(times[i]), new Date(times[i + 1])) ?? 0
    if (levels[i] + used > quantity) return true
  }
  return false
}
