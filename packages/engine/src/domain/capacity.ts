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

const blockSize = 32

function blockPeaks(levels: number[]) {
  const peaks: number[] = []
  for (let i = 0; i + blockSize <= levels.length; i += blockSize) {
    let peak = levels[i]
    for (let j = i + 1; j < i + blockSize; j++) peak = Math.max(peak, levels[j])
    peaks.push(peak)
  }
  return peaks
}

export function capacityProfile(occupancies: readonly Occupancy[]) {
  const { times, levels } = capacityLevels(occupancies)
  let blocks: number[] | undefined
  let scanned = 0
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
    let i = lo
    // Pay for the index only after repeated scans cover a profile's worth
    // of changes. Short windows and one-off checks keep the direct scan.
    if (i + 2 * blockSize <= times.length && times[i + 2 * blockSize - 1] < end) {
      if (!blocks && scanned >= times.length) blocks = blockPeaks(levels)
      if (blocks) {
        while (i % blockSize) peak = Math.max(peak, levels[i++])
        while (i + blockSize <= times.length && times[i + blockSize - 1] < end) {
          peak = Math.max(peak, blocks[i / blockSize])
          i += blockSize
        }
      }
    }
    for (; i < times.length && times[i] < end; i++) {
      peak = Math.max(peak, levels[i])
    }
    if (!blocks) scanned += i - lo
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
