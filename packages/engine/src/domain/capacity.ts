import { MAX_EPOCH_MS } from './units.js'
import { indexedPeak } from './capacityIndex.js'
import type { CapacityMode } from './model.js'

/** Half-open epoch millisecond interval including buffers. */
export type Occupancy = { blockedEnd: number; blockedStart: number; units: number }

export function unitsFor(mode: CapacityMode, guests: number): number {
  return mode === 'per-guest' ? guests : 1
}

/**
 * Summing deltas at a timestamp releases departures
 * before counting arrivals, with no transient peak at a touching boundary.
 */
export function capacityChanges(occupancies: readonly Occupancy[]) {
  const changes = new Map<number, number>()
  for (const { blockedEnd, blockedStart, units } of occupancies) {
    // Preserve Date time clipping for rows supplied by custom storage.
    const start = Math.trunc(blockedStart)
    const end = Math.trunc(blockedEnd)
    if (!(start < end) || start < -MAX_EPOCH_MS || end > MAX_EPOCH_MS) {
      continue
    }
    changes.set(start, (changes.get(start) ?? 0) + units)
    changes.set(end, (changes.get(end) ?? 0) - units)
  }
  return changes
}

function capacityLevels(occupancies: readonly Occupancy[]) {
  const changes = capacityChanges(occupancies)
  // Equal arrivals and departures leave the same load on both sides.
  const times: number[] = []
  for (const [time, delta] of changes) {
    if (delta !== 0) times.push(time)
  }
  times.sort((a, b) => a - b)
  let current = 0
  const levels = times.map((time) => {
    current += changes.get(time)!
    return current
  })
  return { times, levels }
}

export function capacityProfile(occupancies: readonly Occupancy[]) {
  const { times, levels } = capacityLevels(occupancies)
  return indexedPeak(times, levels)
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
