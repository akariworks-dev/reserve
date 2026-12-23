// Sustained HTTP writes against a disposable Payload 4 / PostgreSQL database.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createPayloadStorage } from '@akariworks/reserve-payload'
import { catalog, visits, stage } from './fixtures.ts'
import { loopback } from './loopback.ts'
import { pg, start } from './payload.ts'

function positive(name, fallback) {
  const value = Number(process.env[name] ?? fallback)
  assert.ok(Number.isSafeInteger(value) && value > 0, 'Invalid ' + name)
  return value
}

const seconds = positive('RESERVE_WINDOW_SECONDS', 30)
const windows = positive('RESERVE_WINDOWS', 4)
const limits = {
  p95ms: positive('RESERVE_P95_MS', Number.MAX_SAFE_INTEGER),
  p99ms: positive('RESERVE_P99_MS', Number.MAX_SAFE_INTEGER),
}
const clients = 4
const actions = ['create', 'reschedule', 'cancel']
const violations = []
const target = new URL(pg || 'about:blank')
assert.ok(
  ['postgres:', 'postgresql:'].includes(target.protocol) &&
    target.hostname === '127.0.0.1' &&
    target.pathname === '/reserve_contract' &&
    !target.search,
  'Set RESERVE_TEST_PG to a disposable local reserve_contract database',
)

function summary(values) {
  values.sort((a, b) => a - b)
  const percentile = (p) => values[Math.ceil(values.length * p) - 1]
  return {
    count: values.length,
    p50ms: percentile(0.5),
    p95ms: percentile(0.95),
    p99ms: percentile(0.99),
  }
}

async function exercise(payload, layout) {
  const scope = randomUUID()
  const storage = createPayloadStorage(payload, { scope, layout })
  await storage.syncCatalog(catalog(clients))
  let cycles = 0

  await loopback(payload, scope, layout, false, async ({ bookings }) => {
    async function runWindow(window, duration) {
      const samples = { create: [], reschedule: [], cancel: [] }
      const start = performance.now()
      const end = start + duration
      let stopped = false
      async function worker(index) {
        try {
          do {
            // Share the mandatory pool. Disjoint hours allow every request to succeed.
            const day = ++cycles
            const time = (hour) => new Date(Date.UTC(2032, 0, day, hour + index)).toISOString()
            const plan = visits([{ ...stage, resource: 'staff' + index, startTime: time(9) }])
            let previous
            for (const [i, action] of actions.entries()) {
              const key = day + '-' + action
              const input = previous
                ? {
                    key,
                    id: previous.id,
                    revision: previous.revision,
                    ...(action === 'reschedule' && { startTime: time(13) }),
                  }
                : { key, plan }
              const before = performance.now()
              const receipt = await bookings[action](input, AbortSignal.timeout(30000))
              samples[action].push(performance.now() - before)
              assert.equal(receipt.status, action === 'cancel' ? 'cancelled' : 'pending')
              assert.equal(receipt.revision, i + 1)
              if (previous) assert.equal(receipt.id, previous.id)
              previous = receipt
            }
          } while (!stopped && performance.now() < end)
        } catch (error) {
          stopped = true
          throw error
        }
      }
      const results = await Promise.allSettled(Array.from({ length: clients }, (_, i) => worker(i)))
      const failed = results.find((r) => r.status === 'rejected')
      if (failed) throw failed.reason
      if (!window) return
      const elapsedMs = performance.now() - start
      for (const action of actions) {
        const metrics = summary(samples[action])
        const row = { layout, clients, window, elapsedMs, action, ...metrics }
        console.log('RESERVE_SOAK', JSON.stringify(row))
        for (const [name, max] of Object.entries(limits)) {
          if (metrics[name] > max) violations.push({ ...row, name, max })
        }
      }
    }

    await runWindow(0, Math.min(5000, seconds * 1000))
    for (let i = 1; i <= windows; i++) await runWindow(i, seconds * 1000)
  })

  // Include warmup writes in the consistency check, but exclude them from latency.
  for (const [kind, expected] of Object.entries({
    claims: cycles,
    events: cycles * 3,
    commands: cycles * 3,
    allocations: 0,
  })) {
    const { totalDocs } = await payload.count({
      collection: 'reserve-' + kind,
      overrideAccess: true,
      where: { scope: { equals: scope } },
    })
    assert.equal(totalDocs, expected, layout + ' ' + kind)
  }
  console.log('RESERVE_SOAK_VERIFIED', JSON.stringify({ layout, cycles }))
}

const payload = await start()
try {
  for (const layout of ['embedded', 'indexed']) await exercise(payload, layout)
  assert.deepEqual(violations, [], 'Latency budget exceeded')
} finally {
  await payload.destroy()
}
