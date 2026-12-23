import test from 'node:test'
import assert from 'node:assert/strict'
import { hostWindows } from './waitlist-host.ts'

const sample = (second: number, n: number) => `SAMPLE ${second}
usage_usec ${n * 500000}
throttled_usec ${n * 10}
254:1 wbytes=999
254:0 rbytes=0 wbytes=${9007199254740992n + BigInt(n)}
 254 0 vda 0 0 0 0 ${n} 0 0 ${n * 2} 0 0 0 0 0 0 0 ${n} ${n * 3}
`

test('host counters match the sampled device and preserve small deltas', () => {
  const host = hostWindows(sample(20, 1) + sample(21, 2) + sample(22, 3))
  assert.deepEqual(host({ startedAt: 20600, elapsedMs: 1800 }), {
    sampleMs: 2000, cpuCores: .5, throttledUs: 20, writeBytes: 2,
    disk: { device: '254:0', writes: 2, writeMs: 4, flushes: 2, flushMs: 6 },
  })
})

test('incomplete traces, counter resets and uncovered windows fail closed', () => {
  assert.throws(() => hostWindows(sample(1, 1)), /Incomplete/)
  assert.throws(() => hostWindows(sample(1, 1) + sample(4, 2)), /Gap/)
  assert.throws(() => hostWindows(sample(1, 2) + sample(2, 1)), /reset/)
  const host = hostWindows(sample(1, 1) + sample(2, 2))
  assert.throws(() => host({ startedAt: 1500, elapsedMs: 5000 }), /cover/)
})
