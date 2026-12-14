// Run from packages after building. Synthetic providers, no HTTP or database.
import assert from 'node:assert/strict'
import { createCalendarStore } from '@akariworks/reserve-calendar'

const coverage = { from: 0, to: 86400000 }
const busy = Array.from({ length: 100 }, (_, i) => ({ start: i * 600000, end: i * 600000 + 300000 }))
const bindings = Array.from({ length: 1000 }, (_, i) => ({
  scope: 'host' + (i % 10), code: 'staff' + Math.floor(i / 10),
  bindingId: 'v1', resource: 'staff' + i, maxAgeMs: 60000,
}))

async function run() {
  const store = createCalendarStore()
  bindings.forEach(store.bind)
  const before = performance.now()
  await Promise.all(bindings.map(async b => {
    const page = { scope: b.scope, bindingId: b.bindingId, version: 'current', complete: true, coverage, busy }
    const delayed = Promise.withResolvers()
    const old = store.refresh(b, coverage, () => delayed.promise)
    assert.ok(await store.refresh(b, coverage, async () => page))
    delayed.resolve({ ...page, version: 'late', busy: [] })
    assert.equal(await old, false)
  }))
  const published = performance.now()
  for (const binding of bindings) {
    const copy = store.read(binding)
    assert.equal(copy.version, 'current')
    assert.equal(copy.intervals.length, 100)
    assert.equal(copy.intervals[0].resource, binding.resource)
  }
  return [published - before, performance.now() - published]
}
await run()
const samples = []
for (let i = 0; i < 15; i++) samples.push(await run())
const median = i => samples.map(row => row[i]).sort((a, b) => a - b)[7]
console.log({ runs: samples.length, bindings: bindings.length, intervals: bindings.length * busy.length,
  refreshMedianMs: median(0), readMedianMs: median(1) })
