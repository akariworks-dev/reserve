import assert from 'node:assert/strict'
import { Effect } from 'effect'
import { createReserve } from '@akariworks/reserve'
import { memoryStorage } from '@akariworks/reserve-testing'
import { catalog, clock } from '../../contract/fixtures.ts'
import { poll } from './worker.ts'

const store = memoryStorage(catalog())
const { outbox } = createReserve({
  storage: () => store, clock,
  plugins: [{ name: 'notice', consumers: [{ name: 'mail', deliver: () => assert.fail() }] }],
})
const drain = outbox.drainOutbox!
const batch = { scope: 'clinic' }
const size = 1000
const signal = new AbortController().signal
const runners = {
  async promise() {
    for (let i = 0; i < size; i++) await drain({ ...batch, signal })
  },
  effect() {
    return Effect.runPromise(Effect.gen(function* () {
      for (let i = 0; i < size; i++) yield* poll(drain, batch)
    }))
  },
}
const timings = { promise: [] as number[], effect: [] as number[] }
const order = ['promise', 'effect'] as const
for (let round = 0; round < 10; round++) {
  for (const name of round % 2 ? [...order].reverse() : order) {
    const start = performance.now()
    await runners[name]()
    if (round > 0) timings[name].push((performance.now() - start) * 1000 / size)
  }
}
for (const name of order) {
  console.log(name, timings[name].sort((a, b) => a - b)[4].toFixed(2), 'median microseconds per empty poll')
}
