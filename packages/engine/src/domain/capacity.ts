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
// Binary search and tree traversal only pay off for many complete blocks.
const wideWindow = 32 * blockSize
const minTreeSize = 4 * wideWindow

function blockPeaks(levels: number[]) {
  const peaks: number[] = []
  for (let i = 0; i + blockSize <= levels.length; i += blockSize) {
    let peak = levels[i]
    for (let j = i + 1; j < i + blockSize; j++) peak = Math.max(peak, levels[j])
    peaks.push(peak)
  }
  return peaks
}

// Leaves start at n, so non-power-of-two block counts need no padding.
function buildTree(peaks: number[] | Float64Array) {
  const n = peaks.length
  const tree = new Float64Array(2 * n)
  tree.set(peaks, n)
  for (let i = n - 1; i > 0; i--) tree[i] = Math.max(tree[2 * i], tree[2 * i + 1])
  return tree
}

function completeBlocks(times: number[], first: number, end: number) {
  let lo = first
  let hi = Math.floor(times.length / blockSize)
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    if (times[(mid + 1) * blockSize - 1] < end) lo = mid + 1
    else hi = mid
  }
  return lo
}

function treePeak(tree: Float64Array, first: number, until: number) {
  let left = tree.length / 2 + first
  let right = tree.length / 2 + until
  let peak = -Infinity
  while (left < right) {
    if (left % 2) peak = Math.max(peak, tree[left++])
    if (right % 2) peak = Math.max(peak, tree[--right])
    left = Math.floor(left / 2)
    right = Math.floor(right / 2)
  }
  return peak
}

export function capacityProfile(occupancies: readonly Occupancy[]) {
  const { times, levels } = capacityLevels(occupancies)
  let blocks: number[] | Float64Array | undefined
  let tree: Float64Array | undefined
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
        // Promote a reused large profile only for wide reads. The leaf view
        // replaces the old block array and still serves narrower windows.
        if (times.length >= minTreeSize && i + wideWindow <= times.length &&
            times[i + wideWindow - 1] < end) {
          if (!tree) {
            tree = buildTree(blocks)
            blocks = tree.subarray(blocks.length)
          }
          const first = i / blockSize
          const until = completeBlocks(times, first, end)
          peak = Math.max(peak, treePeak(tree, first, until))
          i = until * blockSize
        } else while (i + blockSize <= times.length && times[i + blockSize - 1] < end) {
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
