import type { CapacityMode } from './model.js'

/** An occupied interval with buffers included. */
export type Occupancy = { blockedEnd: Date; blockedStart: Date; units: number }

export function unitsFor(mode: CapacityMode, guests: number): number {
  return mode === 'per-guest' ? guests : 1
}

/**
 * Compile once per snapshot. Summing deltas at a timestamp releases departures
 * before counting arrivals, with no transient peak at a touching boundary.
 */
export function capacityProfile(occupancies: readonly Occupancy[]) {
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
