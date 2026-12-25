import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { capacityChanges, capacityProfile, type Occupancy } from '../engine/dist/domain/capacity.js'
import { indexedPeak } from '../engine/dist/domain/capacityIndex.js'

const layouts = ['array', 'typed-times', 'typed-both', 'adaptive'] as const
type Layout = typeof layouts[number]

// Keep production clipping, compression and peak queries identical across layouts.
function build(rows: Occupancy[], layout: Layout) {
  if (layout === 'array') return capacityProfile(rows)
  const changes = capacityChanges(rows)
  const keys: number[] = []
  for (const [time, delta] of changes) if (delta !== 0) keys.push(time)
  const times = layout === 'adaptive' && keys.length < 4096
    ? keys.sort((a, b) => a - b)
    : Float64Array.from(keys).sort()
  const levels = layout === 'typed-both' ? new Float64Array(times.length) : new Array<number>(times.length)
  let current = 0
  for (let i = 0; i < times.length; i++) {
    current += changes.get(times[i])!
    levels[i] = current
  }
  return indexedPeak(times, levels)
}

function median(samples: number[]) {
  return +samples.sort((a, b) => a - b)[Math.floor(samples.length / 2)].toFixed(3)
}

function measure(layout: Layout, count: number, duration: number, width: number, varied: boolean) {
  const epoch = Date.parse('2032-01-05')
  const rows = Array.from({ length: count }, (_, i) => ({
    blockedStart: epoch + i * 60_000, blockedEnd: epoch + (i + duration) * 60_000,
    units: varied ? 1 + i % 7 : 1,
  }))
  const starts = Array.from({ length: 2000 }, (_, i) => epoch + (i * 37 % count) * 60_000)
  const span = width * 60_000
  // Independent minute-by-minute oracle for these aligned fixtures.
  let used = 0
  const load = Array.from({ length: count + duration }, (_, i) => {
    used += (rows[i]?.units ?? 0) - (rows[i - duration]?.units ?? 0)
    return used
  })
  const expected = starts.map(start => {
    const first = (start - epoch) / 60_000
    let peak = 0
    for (let i = first; i < first + width && i < load.length; i++) peak = Math.max(peak, load[i])
    return peak
  })
  const output = new Float64Array(starts.length)
  const builds = [], reads = [], totals = []
  for (let run = 0; run < 15; run++) {
    const start = performance.now()
    const peak = build(rows, layout)
    const built = performance.now()
    for (let i = 0; i < starts.length; i++) output[i] = peak(starts[i], starts[i] + span)
    const done = performance.now()
    assert.deepEqual([...output], expected)
    if (run >= 4) {
      builds.push(built - start)
      reads.push(done - built)
      totals.push(done - start)
    }
  }

  global.gc!()
  global.gc!() // Allow unreferenced ArrayBuffers to be released before sampling.
  const before = process.memoryUsage()
  const profiles = Array.from({ length: 48 }, () => build(rows, layout))
  for (const peak of profiles) {
    for (let i = 0; i < 8; i++) peak(starts[i], starts[i] + span)
  }
  global.gc!()
  const after = process.memoryUsage()
  for (const peak of profiles) assert.equal(peak(starts[0], starts[0] + span), expected[0])
  // Force input and verification buffers to stay alive across both samples.
  assert.deepEqual([...output], expected)
  assert.equal(rows.length, count)
  const kib = (bytes: number) => bytes < 0 ? null : +(bytes / profiles.length / 1024).toFixed(1)
  const heap = after.heapUsed - before.heapUsed
  const buffers = after.arrayBuffers - before.arrayBuffers
  console.log(JSON.stringify({ layout, count, duration, width, varied, buildMs: median(builds),
    readMs: median(reads), totalMs: median(totals), heapKiB: kib(heap), bufferKiB: kib(buffers),
    retainedKiB: kib(heap + buffers) }))
}

// Each strategy gets its own V8 process. Only adaptive mixes representations.
if (process.argv[2]) {
  const layout = layouts.find(name => name === process.argv[2])
  assert.ok(layout && global.gc)
  measure(layout, 100, 30, 10, true)
  measure(layout, 10000, 1, 1440, false)
  measure(layout, 10000, 3000, 10, true)
  measure(layout, 10000, 3000, 3600, true)
  measure(layout, 100, 30, 11, true) // Revisit small profiles after warming large ones.
} else {
  for (const layout of layouts) {
    execFileSync(process.execPath, ['--expose-gc', process.argv[1], layout], { stdio: 'inherit' })
  }
}
