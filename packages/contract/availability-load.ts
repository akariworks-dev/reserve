import assert from 'node:assert/strict'
import { monitorEventLoopDelay, PerformanceObserver } from 'node:perf_hooks'
import { setImmediate } from 'node:timers/promises'
import type { Pool } from 'pg'
import { createReserve } from '@akariworks/reserve'
import type { Storage } from '@akariworks/reserve/storage'
import { clock, query } from './fixtures.ts'

// The next day is empty in both layouts. The owner still has one active
// claim. This isolates catalog and quota reads from interval density.
export async function availabilityLoad(scope: string, adapters: { name: string; storage: Storage; pool: Pool }[]) {
  const request = { ...query, projection: 'summary' as const, range: { from: '2032-01-06', to: '2032-01-07' } }
  const jobs = adapters.map(({ name, storage, pool }) => {
    const reserve = createReserve({ storage: () => storage, clock, constraints: { maxActivePerOwner: 2 } })
    const { availability } = reserve.forRequest({ scope, principal: 'one', timezone: 'UTC' })
    return { name, pool, read: () => availability.search(request) }
  })
  const expected = await jobs[0].read()
  assert.equal(expected[0].slotCount, 29)
  for (const clients of [1, 10, 25, 50, 100]) {
    for (const { name, pool, read } of jobs.reverse()) {
      await Promise.all(Array.from({ length: Math.max(clients, 10) }, read))
      const times: number[] = []
      const delay = monitorEventLoopDelay({ resolution: 5 })
      let gcMs = 0, queued = 0, rss = 0
      const observer = new PerformanceObserver(list => {
        for (const entry of list.getEntries()) gcMs += entry.duration
      })
      const sampler = setInterval(() => {
        queued = Math.max(queued, pool.waitingCount)
        rss = Math.max(rss, process.memoryUsage.rss())
      }, 5)
      observer.observe({ entryTypes: ['gc'] })
      delay.enable()
      try {
        const cpu = process.cpuUsage()
        const start = performance.now()
        await Promise.all(Array.from({ length: clients }, async () => {
          for (let i = 0; i < 200 / clients; i++) {
            const begin = performance.now()
            const result = await read()
            times.push(performance.now() - begin)
            assert.deepEqual(result, expected)
          }
        }))
        const elapsed = performance.now() - start
        const work = process.cpuUsage(cpu)
        await setImmediate()
        times.sort((a, b) => a - b)
        const q = (p: number) => +times[Math.ceil(p * times.length) - 1].toFixed(2)
        console.log(JSON.stringify({ name, clients, samples: times.length, poolMax: pool.options.max,
          p50: q(.5), p95: q(.95), p99: q(.99), requestsPerSecond: Math.round(1000 * times.length / elapsed),
          cpuMs: Math.round((work.user + work.system) / 1000), gcMs: Math.round(gcMs),
          eventLoopP99ms: +(delay.percentile(99) / 1e6).toFixed(2), queued, rssMiB: Math.round(rss / 1048576) }))
      } finally {
        delay.disable()
        clearInterval(sampler)
        observer.disconnect()
      }
    }
  }
}
