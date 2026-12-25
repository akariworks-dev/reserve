type Values = number[] | Float64Array

const blockSize = 32
// Binary search and tree traversal only pay off for many complete blocks.
const wideWindow = 32 * blockSize
const minTreeSize = 4 * wideWindow

function blockPeaks(levels: Values) {
  const peaks: number[] = []
  for (let i = 0; i + blockSize <= levels.length; i += blockSize) {
    let peak = levels[i]
    for (let j = i + 1; j < i + blockSize; j++) peak = Math.max(peak, levels[j])
    peaks.push(peak)
  }
  return peaks
}

// Leaves start at n, so non-power-of-two block counts need no padding.
function buildTree(peaks: number[]) {
  const n = peaks.length
  const tree = new Float64Array(2 * n)
  tree.set(peaks, n)
  for (let i = n - 1; i > 0; i--) tree[i] = Math.max(tree[2 * i], tree[2 * i + 1])
  return tree
}

function completeBlocks(times: Values, first: number, end: number) {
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

type CapacityIndex =
  | { kind: 'scan'; scanned: number }
  | { kind: 'blocks'; peaks: number[] }
  | { kind: 'tree'; peaks: Float64Array; tree: Float64Array }

function upperBound(times: Values, start: number) {
  let lo = 0
  let hi = times.length
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    if (times[mid] <= start) lo = mid + 1
    else hi = mid
  }
  return lo
}

function covers(times: Values, offset: number, count: number, end: number) {
  return offset + count <= times.length && times[offset + count - 1] < end
}

// Pay for blocks after scanning one profile's worth of changes. For wide
// reads the tree replaces the block array, retaining its leaves as a view.
function indexedBlocks(index: CapacityIndex, levels: Values, wide: boolean) {
  if (index.kind === 'scan') index = { kind: 'blocks', peaks: blockPeaks(levels) }
  if (index.kind === 'blocks' && wide) {
    const tree = buildTree(index.peaks)
    index = { kind: 'tree', peaks: tree.subarray(index.peaks.length), tree }
  }
  return index
}

export function indexedPeak(times: Values, levels: Values) {
  let index: CapacityIndex = { kind: 'scan', scanned: 0 }
  function peakIn(start: number, end: number): number {
    if (!(start < end)) return 0
    const first = upperBound(times, start)
    let peak = levels[first - 1] ?? 0
    let i = first
    const ready = index.kind !== 'scan' || index.scanned >= times.length
    if (ready && covers(times, i, 2 * blockSize, end)) {
      // Scan the unaligned prefix, then use only complete blocks inside [start, end).
      while (i % blockSize) peak = Math.max(peak, levels[i++])
      const wide = times.length >= minTreeSize && covers(times, i, wideWindow, end)
      index = indexedBlocks(index, levels, wide)
      if (wide && index.kind === 'tree') {
        const firstBlock = i / blockSize
        const until = completeBlocks(times, firstBlock, end)
        peak = Math.max(peak, treePeak(index.tree, firstBlock, until))
        i = until * blockSize
      } else {
        while (covers(times, i, blockSize, end)) {
          peak = Math.max(peak, index.peaks[i / blockSize])
          i += blockSize
        }
      }
    }
    for (; i < times.length && times[i] < end; i++) peak = Math.max(peak, levels[i])
    if (index.kind === 'scan') index.scanned += i - first
    return peak
  }

  // Report the actual release time even when it lies beyond the probe.
  // A seek can extend the probe after a jump. Summary scans keep a fixed end.
  function overloads(start: number, end: number, limit: number, visit: (a: number, b: number) => number | void) {
    const first = Math.max(0, upperBound(times, start) - 1)
    let i = first
    for (; i < times.length && times[i] < end; i++) {
      if (levels[i] <= limit) continue
      const nextEnd = visit(Math.max(start, times[i]), times[i + 1] ?? end)
      if (nextEnd !== undefined) end = nextEnd
    }
    return i - first
  }
  return Object.assign(peakIn, { overloads })
}
