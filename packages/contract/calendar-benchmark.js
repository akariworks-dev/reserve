// Local cost of publishing and reading a rolling window, without provider I/O.
import assert from 'node:assert/strict'
import { createCalendarStore } from '@akariworks/reserve-calendar'

const coverage = { from: 0, to: 86400000 }
const busy = Array.from({ length: 100 }, (_, i) => ({ start: i * 600000, end: i * 600000 + 300000 }))
for (const size of [10, 100, 1000]) {
  const store = createCalendarStore()
  const bindings = Array.from({ length: size }, (_, i) => ({
    scope: 'clinic', code: 'staff' + i, bindingId: 'v1-' + i, resource: 'staff' + i, maxAgeMs: 60000,
  }))
  bindings.forEach(store.bind)
  const start = performance.now()
  for (const binding of bindings) {
    const ok = await store.refresh(binding, coverage, async () => ({
      scope: binding.scope, bindingId: binding.bindingId, version: '1', coverage, complete: true, busy,
    }))
    assert.ok(ok)
  }
  const published = performance.now()
  const count = bindings.reduce((total, b) => total + store.read(b).intervals.length, 0)
  assert.equal(count, size * busy.length)
  console.log({ size, count, publishMs: published - start, readMs: performance.now() - published })
}
