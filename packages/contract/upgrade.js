// Run with a trusted, unpacked previous release and a disposable local PostgreSQL database.
import { seedDeadline } from './upgrade-deadline.ts'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Pool } from 'pg'
import { createReserve } from '@akariworks/reserve'
import { createPostgresStorage, installPostgres } from '@akariworks/reserve-postgres'
import { operations } from '@akariworks/reserve-contracts'
import { seriesOperations } from '@akariworks/reserve-contracts/series'
import { waitlistOperations } from '@akariworks/reserve-contracts/waitlist'
import { createWaitlist, installWaitlist } from '@akariworks/reserve-waitlist'
import { createSeries, getSeries, installSeries, changeOccurrence, previewCancellation } from '@akariworks/reserve-recurrence'
import { catalog, clock, query, stage, visits } from './fixtures.ts'

const previous = process.argv[2]
assert.ok(previous, 'Pass the previous release directory with the previous Reserve packages')
const connectionString = process.env.RESERVE_TEST_PG
const target = new URL(connectionString || 'about:blank')
assert.ok(
  ['postgres:', 'postgresql:'].includes(target.protocol) &&
    target.hostname === '127.0.0.1' &&
    target.pathname === '/reserve_contract' &&
    !target.search,
  'Set RESERVE_TEST_PG to a disposable local reserve_contract database',
)
const manifest = (dir) => JSON.parse(readFileSync(resolve(dir, 'package.json'), 'utf8'))
const base = resolve(previous, 'node_modules')
const installed = name => manifest(name).name
const version = manifest(resolve(base, installed('engine'))).version
const modules = new Map()
let exportsChecked = 0
for (const name of manifest('.').workspaces) {
  const dir = resolve(base, installed(name))
  const pkg = manifest(dir)
  assert.equal(pkg.name, installed(name))
  assert.equal(pkg.version, version)
  for (const [path, entry] of Object.entries(pkg.exports)) {
    const specifier = manifest(name).name + path.slice(1)
    const old = await import(pathToFileURL(resolve(dir, entry.default)))
    const current = await import(specifier)
    assert.notEqual(current, old, 'Expected a separate installation of ' + specifier)
    for (const key of Object.keys(old)) {
      assert.ok(Object.hasOwn(current, key), specifier + ' is missing ' + key)
      assert.equal(typeof current[key], typeof old[key], specifier + ' export ' + key)
      exportsChecked++
    }
    modules.set(specifier, old)
  }
}
const routes = (list) =>
  list.map(({ operation, name, path, success }) => [operation ?? name, path, success]).sort()
let routeCount = 0
for (const [suffix, field, current] of [
  ['', 'operations', operations],
  ['/series', 'seriesOperations', seriesOperations],
  ['/waitlist', 'waitlistOperations', waitlistOperations],
]) {
  const prior = modules.get('@akariworks/reserve-contracts' + suffix)
  assert.deepEqual(routes(current), routes(prior[field]), field)
  routeCount += current.length
}
console.log(
  version,
  modules.size,
  'entry points,',
  exportsChecked,
  'runtime exports,',
  routeCount,
  'routes',
)

const pool = new Pool({ connectionString })
const before = modules.get('@akariworks/reserve-postgres')
const oldEngine = modules.get('@akariworks/reserve')
const scope = randomUUID()
const request = { scope, principal: 'customer' }
const delivered = []
function bind(factory, adapter) {
  const booking = [
    { code: 'size', allows: ({ steps }) => steps.every((step) => step.guestCount <= 2) },
  ]
  return factory({
    clock,
    storage: (scope) => adapter(pool, { scope }),
    policies: { booking },
    outbox: ['mail'],
    plugins: [
      {
        name: 'notifications',
        consumers: [
          {
            name: 'mail',
            deliver(event, { deliveryId }) {
              delivered.push([event.eventId, deliveryId])
            },
          },
        ],
      },
    ],
  })
}
async function comparePlans(previous, current, activeId) {
  let checks = 0
  let nonempty = 0
  for (const exclude of [false, true]) {
    for (const count of [1, 2, 3, 4]) {
      const resources = { anyOf: Array.from({ length: count }, (_, i) => 'staff' + i) }
      for (const guestCount of [1, 2, 3]) {
        const steps = [{ id: 'one', serviceId: 'visit', resources, guestCount }]
        if (!exclude) steps.push({ id: 'two', serviceId: 'other', resources, maxGapMinutes: 30 })
        for (const limit of [1, 5]) {
          for (let hour = 8; hour < 18; hour++) {
            const input = {
              range: query.range,
              steps,
              limit,
              notBefore: '2032-01-05T' + String(hour).padStart(2, '0') + ':00:00.000Z',
              ...(exclude ? { excludeReservationId: activeId } : {}),
            }
            const expected = await previous.availability.findPlans(structuredClone(input))
            const actual = await current.availability.findPlans(input)
            assert.deepEqual(actual, expected, JSON.stringify(input))
            checks++
            if (expected.length) nonempty++
          }
        }
      }
    }
  }
  assert.ok(nonempty > 0 && nonempty < checks)
  console.log(version, checks, 'planner comparisons,', nonempty, 'nonempty')
}

async function snapshot() {
  const rows = {}
  for (const table of ['claims', 'commands', 'events', 'deliveries', 'allocations', 'catalog']) {
    rows[table] = (
      await pool.query(
        'SELECT * FROM reserve_core.' + table + ' AS r WHERE scope=$1 ORDER BY to_jsonb(r)',
        [scope],
      )
    ).rows
  }
  return rows
}
// Preserve the series creation namespace and the separate edit namespace.
// The previous reader must see a new exception without replaying the edit.
async function seedSeries(previousHost) {
  const previous = modules.get('@akariworks/reserve-recurrence')
  await previous.installSeries(pool)
  const scope = randomUUID()
  await previousHost.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog())
  const ctx = { pool, scope, actor: 'case-😀', clock }
  const input = {
    key: 'series-😀', plan: visits([stage]),
    rule: { first: '2032-01-05', time: '09:00', timeZone: 'UTC', frequency: 'daily', count: 3 },
  }
  const created = await previous.createSeries(ctx, input)
  const ref = { seriesId: created.seriesId }
  return async () => {
    await installSeries(pool)
    assert.deepEqual(await createSeries(ctx, input), created)
    await assert.rejects(getSeries({ ...ctx, actor: 'other' }, ref), { code: 'not_found' })
    const edit = { ...ref, action: 'reschedule', startTime: '2032-01-06T12:00Z', index: 1,
      revision: created.revision, bookingRevision: created.occurrences[1].receipt.revision, key: 'move' }
    const changed = await changeOccurrence(ctx, edit)
    assert.deepEqual(await previous.changeOccurrence(ctx, edit), changed)
    assert.deepEqual(await previous.createSeries(ctx, input), created)
    const view = await previous.getSeries(ctx, ref)
    assert.deepEqual(await getSeries(ctx, ref), view)
    assert.equal(view.revision, 2)
    const preview = await previewCancellation(ctx, ref)
    assert.deepEqual(preview.skipped, [{ index: 1, reason: 'exception' }])
    assert.deepEqual(preview.command.targets.map(t => t.index), [0, 2])
    console.log(version, 'series create, edit, exception and rollback replay verified')
  }
}

// A legacy any-of window and a list of singleton teams must identify the
// very same queue and command. Exercise persisted keys across installations.
async function seedWaiting(previousHost) {
  const previous = modules.get('@akariworks/reserve-waitlist')
  await previous.installWaitlist(pool)
  const scope = randomUUID()
  await previousHost.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog())
  const config = { pool, scope, reserve: { clock } }
  const owner = previous.createWaitlist(config).forOwner('customer')
  const range = { serviceId: stage.service, from: stage.startTime, to: '2032-01-05T10:00Z' }
  const legacy = { window: { ...range, resourceIds: ['staff1', 'staff0'] }, key: 'join' }
  const waiting = await owner.join(legacy)
  return async () => {
    await installWaitlist(pool)
    const worker = createWaitlist({ ...config, context: (_, operation) => ({
      principal: operation === 'match' ? 'matcher' : 'staff', grants: { actForOwner: true },
    }) })
    const customer = worker.forOwner('customer')
    const window = { ...range, resourceSets: [['staff0'], ['staff1']] }
    assert.deepEqual(await customer.join(legacy), waiting)
    assert.deepEqual(await customer.join({ window, key: legacy.key }), waiting)
    const offer = await worker.match({ window, key: 'offer' })
    assert.equal(offer.entryId, waiting.entryId)
    assert.deepEqual(await owner.get(waiting.entryId), offer)
    const input = { entryId: offer.entryId, revision: offer.revision, key: 'accept' }
    const accepted = await customer.accept(input)
    assert.deepEqual(await owner.accept(input), accepted)
    const claim = await before.createPostgresStorage(pool, { scope }).claim(accepted.booking.id)
    assert.equal(claim.actor, 'customer')
    const events = await pool.query("SELECT body->>'principal' principal FROM reserve_core.events WHERE scope=$1 ORDER BY body->>'action'", [scope])
    assert.deepEqual(events.rows.map(row => row.principal), ['staff', 'matcher'])
    console.log(version, 'waitlist queue, join replay, offer and rollback replay verified')
  }
}

try {
  await before.installPostgres(pool)
  const prior = { createReserve: oldEngine.createReserve, createPostgresStorage: before.createPostgresStorage }
  const current = { createReserve, createPostgresStorage }
  const verifyConversion = await seedDeadline(pool, prior, true)
  const old = bind(oldEngine.createReserve, before.createPostgresStorage)
  const verifyWaiting = await seedWaiting(old)
  const verifySeries = await seedSeries(old)
  await old.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog(4))
  const api = old.forRequest(request)
  const receipts = []
  async function write(group, method, data) {
    const input = { ...data, key: 'command-' + receipts.length }
    const result = await api[group][method](input)
    receipts.push({ group, method, input, result })
    return { id: result.id, revision: result.revision }
  }
  const plan = visits([stage])
  await write('holds', 'release', await write('holds', 'create', { plan }))
  const bought = await write('holds', 'convert', await write('holds', 'create', { plan }))
  const confirmed = await write('bookings', 'confirm', bought)
  const moved = await write('bookings', 'reschedule', {
    ...confirmed,
    startTime: '2032-01-05T11:00Z',
  })
  await write('bookings', 'cancel', moved)
  const active = await write('bookings', 'create', { plan })
  const original = await snapshot()
  assert.equal(original.commands.length, receipts.length)
  assert.equal(original.events.length, receipts.length)
  assert.equal(original.deliveries.length, receipts.length)

  await installPostgres(pool)
  await verifyWaiting()
  await verifySeries()
  await verifyConversion(current)
  const upgraded = bind(createReserve, createPostgresStorage)
  const next = upgraded.forRequest(request)
  for (const { group, method, input, result } of receipts) {
    assert.deepEqual(await next[group][method](input), result)
  }
  await comparePlans(api, next, active.id)
  assert.deepEqual(await snapshot(), original)
  const timed = createReserve({
    clock, settings: { pendingMs: 1000 },
    storage: (scope) => createPostgresStorage(pool, { scope }),
  }).forRequest(request)
  // Enabling the rule must not retroactively change an existing booking.
  assert.deepEqual(await timed.bookings.get({ id: active.id }), await api.bookings.get({ id: active.id }))
  const change = { ...active, key: 'new-confirm' }
  const receipt = await next.bookings.confirm(change)
  // Reopen with the previous code, including its adapter, after a new write.
  const rollback = bind(oldEngine.createReserve, before.createPostgresStorage).forRequest(request)
  assert.deepEqual(await rollback.bookings.confirm(change), receipt)
  assert.equal((await rollback.bookings.get({ id: active.id })).status, 'confirmed')
  const events = (await snapshot()).events
  assert.equal(events.length, receipts.length + 1)
  for (let i = 0; i < events.length; i++) {
    const report = await upgraded.outbox.drainOutbox({ scope })
    assert.deepEqual(report.failures, [])
    if (!report.delivered) break
  }
  assert.equal(delivered.length, events.length)
  assert.deepEqual(new Set(delivered.map(([id]) => id)), new Set(events.map((row) => row.event_id)))
  assert.equal(new Set(delivered.map(([, key]) => key)).size, events.length)
  assert.equal((await old.outbox.inspectOutbox({ scope, consumer: 'mail' })).pending, 0)
  const verifyCreation = await seedDeadline(pool, current, false)
  await verifyCreation(prior)
  console.log(version, 'existing booking unchanged, timed booking replay and expiry verified on rollback')
  console.log(version, 'timed conversion replay and expiry verified on upgrade')
  console.log(
    version,
    receipts.length,
    'replays, one rollback replay,',
    delivered.length,
    'deliveries',
  )
} finally {
  await pool.end()
}
