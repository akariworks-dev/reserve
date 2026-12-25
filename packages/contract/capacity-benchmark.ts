import assert from 'node:assert/strict'
import { capacityProfile } from '../engine/dist/domain/capacity.js'

if (!global.gc) throw new Error('Run with node --expose-gc')
const collect = global.gc
const epoch = Date.parse('2032-01-05')
const minute = 60_000
const count = 10_000
const queries = 2_000

function measure(name: string, duration: number, width: number, varied = false) {
  // One new booking per minute. Windows start after the initial ramp-up.
  const rows = Array.from({ length: count }, (_, i) => ({
    blockedStart: epoch + i * minute, blockedEnd: epoch + (i + duration) * minute, units: varied ? i % 7 + 1 : 1,
  }))
  const starts = Array.from({ length: queries }, (_, i) =>
    epoch + (duration + (i * 37) % (count - width - duration)) * minute)
  // 3000 consecutive units contain 428 full cycles plus four terms.
  const expected = varied ? 428 * 28 + 7 + 6 + 5 + 4 : duration
  function read(peak: ReturnType<typeof capacityProfile>) {
    let sum = 0
    for (const start of starts) sum += peak(start, start + width * minute)
    assert.equal(sum, queries * expected)
  }
  const builds = []
  const reads = []
  for (let i = 0; i < 9; i++) {
    const start = performance.now()
    const peak = capacityProfile(rows)
    const built = performance.now()
    read(peak)
    const done = performance.now()
    if (i >= 2) {
      builds.push(built - start)
      reads.push(done - built)
    }
  }
  collect()
  const before = process.memoryUsage()
  const profiles = Array.from({ length: 64 }, () => capacityProfile(rows))
  for (const peak of profiles) {
    for (let i = 0; i < 8; i++) peak(starts[i], starts[i] + width * minute)
  }
  collect()
  const after = process.memoryUsage()
  for (const peak of profiles) assert.equal(peak(starts[0], starts[0] + width * minute), expected)
  const median = (values: number[]) => +values.sort((a, b) => a - b)[3].toFixed(3)
  console.log({ name, buildMs: median(builds), readMs: median(reads),
    retainedHeapKiBPerProfile: +((after.heapUsed - before.heapUsed) / profiles.length / 1024).toFixed(1),
    retainedBufferKiBPerProfile: +((after.arrayBuffers - before.arrayBuffers) / profiles.length / 1024).toFixed(1) })
}

measure('touching', 1, 1440)
measure('overlap', 3000, 3600)
measure('short', 3000, 10)
measure('varied', 3000, 3600, true)
