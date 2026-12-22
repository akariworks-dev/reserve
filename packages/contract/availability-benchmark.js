// Compare two installed workspaces against the same disposable database and SDK.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { importClaims } from '@akariworks/reserve/admin'
import { createPayloadStorage, reservationPlugin } from '@akariworks/reserve-payload'
import { catalog, historical } from './fixtures.js'
import { loopback } from './loopback.js'
import { pg, start } from './payload.js'

const { RESERVE_BASELINE, RESERVE_CSV, RESERVE_MAX_P95_RATIO } = process.env
if (!pg || !RESERVE_BASELINE) throw Error('Set RESERVE_TEST_PG and RESERVE_BASELINE (trusted @akariworks/reserve-payload directory)')
const baseline = await import(pathToFileURL(resolve(RESERVE_BASELINE, 'index.js')).href)
assert.notEqual(baseline.reservationPlugin, reservationPlugin, 'Use a separate baseline installation')
const limit = RESERVE_MAX_P95_RATIO === undefined ? Infinity : Number(RESERVE_MAX_P95_RATIO)
assert.ok(limit > 0)
const scope = randomUUID()
const seed = catalog(4)
const payload = await start()
const cases = []
for (const clients of [1, 8]) {
  for (const [name, workers, startDay, days] of [
    ['empty', 1, 5, 1], ['busy', 1, 6, 1], ['team-empty', 4, 5, 1], ['team-busy', 4, 6, 1],
    ['week', 4, 5, 7], ['calendar', 4, 5, 18],
  ]) {
    const day = n => new Date(Date.UTC(2032, 0, n)).toISOString().slice(0, 10)
    const input = {
      serviceId: 'visit', projection: days > 1 ? 'summary' : 'slots',
      range: { from: day(startDay), to: day(startDay + days) },
      alternatives: seed.resources.slice(0, workers).map(({ id }) => ({ id, resources: [id, 'pool'] })),
    }
    const result = () => ({ samples: [], ms: 0 })
    cases.push({ name, clients, input, days, workers, baseline: result(), candidate: result() })
  }
}

// A per-request host policy keeps the policy path active in both versions.
const wrap = plugin => options => plugin({
  ...options, authorize: () => ({ scope, principal: 'benchmark', actor: 'benchmark', timezone: 'Europe/Warsaw',
    policies: { booking: [{ code: 'staff', allows: ({ allocations }) => allocations.some(l => l.resource.startsWith('staff')) }] },
  }),
})
const csv = ['scenario,clients,version,round,request,ms']
async function run(api, version, scenario, round) {
  const { input, clients, expected, name } = scenario
  const total = scenario[version]
  const count = round === 0 ? 16 : 40
  for (let i = 0; i < count; i += clients) {
    const batch = performance.now()
    const rows = await Promise.all(Array.from({ length: clients }, async () => {
      const start = performance.now()
      const slots = await api.availability.search(input)
      return { slots, elapsed: performance.now() - start }
    }))
    if (round) total.ms += performance.now() - batch
    for (const [n, row] of rows.entries()) {
      // Compare every field, including the stable order of equally timed offers.
      assert.deepEqual(row.slots.map(({ plan, ...offer }) => offer), expected)
      if (!round) continue
      total.samples.push(row.elapsed)
      csv.push([name, clients, version, round, i + n, row.elapsed.toFixed(5)].join(','))
    }
  }
}

function report({ samples, ms }) {
  samples.sort((a, b) => a - b)
  const q = p => +samples[Math.ceil(p * samples.length) - 1].toFixed(2)
  return { count: samples.length, p50: q(.5), p95: q(.95), rps: +(samples.length * 1000 / ms).toFixed(1) }
}
try {
  const storage = createPayloadStorage(payload, { scope })
  await storage.syncCatalog(seed)
  const claims = Array.from({ length: 9 }, (_, i) => {
    const claim = historical('busy' + i)
    const start = Date.UTC(2032, 0, 6 + 2 * i, 10)
    claim.lines = claim.lines.map(l => ({ ...l,
      startTime: new Date(start).toISOString(), endTime: new Date(start + 3600000).toISOString(),
      blockedStart: start, blockedEnd: start + 3600000,
    }))
    return claim
  })
  await importClaims(storage, { claims, pendingUntil: 'end', dryRun: false })
  await loopback(payload, scope, 'embedded', false, old =>
    loopback(payload, scope, 'embedded', false, async next => {
      for (const scenario of cases) {
        const { days, workers, name, input } = scenario
        scenario.expected = (await old.availability.search(input)).map(({ plan, ...offer }) => offer)
        const length = days === 1 ? workers * (name.endsWith('busy') ? 22 : 29) : days
        assert.equal(scenario.expected.length, length)
        for (let round = 0; round <= 4; round++) {
          const versions = [['baseline', old], ['candidate', next]]
          if (round % 2 === 0) versions.reverse()
          for (const [version, api] of versions) await run(api, version, scenario, round)
        }
        const baseline = report(scenario.baseline)
        const candidate = report(scenario.candidate)
        const { clients } = scenario
        console.log('RESERVE_AVAILABILITY', JSON.stringify({ name, clients, baseline, candidate }))
        if (clients === 8 && ['team-empty', 'calendar'].includes(name) &&
          candidate.p95 > baseline.p95 * limit) process.exitCode = 1
      }
    }, wrap(reservationPlugin)), wrap(baseline.reservationPlugin))
  if (RESERVE_CSV) await writeFile(RESERVE_CSV, csv.join('\n') + '\n', { flag: 'wx' })
} finally {
  await payload.destroy()
}
