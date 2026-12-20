import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { createReserveClient } from '@akariworks/reserve-sdk'
import { importClaims, type HistoricalClaim } from '@akariworks/reserve'
import { createPayloadStorage } from '@akariworks/reserve-payload'
import { catalog } from './fixtures.js'
import { loopback } from './loopback.js'
import { pg, start } from './payload.js'

if (!pg) throw Error('A disposable RESERVE_TEST_PG database is required')
const payload = await start()
const seed = catalog(48)
seed.resources.pop()
seed.services = seed.services.filter(s => s.id === 'other')
// Both layouts contain the same 192 confirmed visits. Only 8 are relevant
// to the two requested workers, and none overlap the next day's query.
const claims = seed.resources.flatMap<HistoricalClaim>(({ id }) => [9, 10, 11, 12].map(hour => {
  const blockedStart = Date.UTC(2032, 0, 5, hour)
  const blockedEnd = blockedStart + 3600000
  return {
    id: id + '-' + hour, status: 'confirmed', actor: 'load',
    lines: [{
      service: 'other', resource: id, guestCount: 1, units: 1, blockedStart, blockedEnd,
      startTime: new Date(blockedStart).toISOString(), endTime: new Date(blockedEnd).toISOString(),
    }],
  }
}))
type Layout = 'indexed' | 'embedded'
const totals = new Map<string, { times: number[]; elapsed: number }>()
const scopes = new Map<Layout, string>()
async function measure(layout: Layout) {
  await loopback(payload, scopes.get(layout), layout, false, async (client: ReturnType<typeof createReserveClient>) => {
    for (const [name, day, expected] of [['overlap', 5, 26], ['empty', 6, 58]] as const) {
      const key = layout + '-' + name
      const result = totals.get(key) ?? { times: [], elapsed: 0 }
      totals.set(key, result)
      const input = {
        serviceId: 'other', resources: { anyOf: ['staff0', 'staff1'] },
        range: { from: '2032-01-0' + day, to: '2032-01-0' + (day + 1) },
      }
      for (let i = -4; i < 20; i++) {
        const batch = performance.now()
        await Promise.all(Array.from({ length: 4 }, async () => {
          const start = performance.now()
          const slots = await client.availability.search(input)
          assert.equal(slots.length, expected)
          if (i >= 0) result.times.push(performance.now() - start)
        }))
        if (i >= 0) result.elapsed += performance.now() - batch
      }
    }
  })
}
try {
  for (const layout of ['embedded', 'indexed'] as const) {
    const scope = randomUUID()
    scopes.set(layout, scope)
    const storage = createPayloadStorage(payload, { scope, layout })
    await storage.syncCatalog(seed)
    await importClaims(storage, { claims, pendingUntil: 'end', dryRun: false })
  }
  for (const layout of ['embedded', 'indexed', 'indexed', 'embedded'] as const) await measure(layout)
  for (const [name, { times, elapsed }] of totals) {
    times.sort((a, b) => a - b)
    const q = (p: number) => +times[Math.ceil(p * times.length) - 1].toFixed(2)
    console.log('RESERVE_LAYOUT_HTTP', JSON.stringify({
      name, count: times.length, p50ms: q(.50), p95ms: q(.95), rps: +(times.length * 1000 / elapsed).toFixed(1),
    }))
  }
} finally {
  await payload.destroy()
}
