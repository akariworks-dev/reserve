import assert from 'node:assert/strict'
import test from 'node:test'
import { importClaims } from '@akariworks/reserve/admin'
import { createReservationEngine } from '@akariworks/reserve/adapter'
import { memoryStorage } from '@akariworks/reserve-testing'
import { catalog, clock, historical, query, stage, visits } from './fixtures.ts'

const at = hhmm => '2032-01-05T' + hhmm + ':00.000Z'
const check = startTime => ({ resourceIds: ['staff0'], serviceId: 'visit', startTime })
const command = (key, startTime) => ({ key, plan: visits([{ ...stage, startTime }]) })

test('import releases expired pending capacity and counts visits separately from buffers', async () => {
  const pending = { ...historical(), status: 'pending' }
  const batch = { claims: [pending, historical('next')], maxActivePerOwner: 1,
    pendingUntil: 'start', clock: () => Date.parse(at('09:00')) }
  const storage = memoryStorage(catalog())
  await assert.rejects(importClaims(storage, { ...batch, clock: () => batch.clock() - 1 }),
    { code: 'owner_limit' })
  assert.equal((await importClaims(storage, { ...batch, dryRun: false })).inserted, 2)

  const next = historical('next')
  for (const line of next.lines) line.endTime = at('09:35')
  // The first visit has ended, but its cleanup buffer still occupies both resources.
  await assert.rejects(importClaims(memoryStorage(catalog()), {
    ...batch, claims: [historical(), next], clock: () => Date.parse(at('09:30')),
  }), { code: 'import_conflict' })
})

test('import validates stored occupancy and ignores rows at the expiry boundary', async () => {
  const store = memoryStorage(catalog())
  const batch = { claims: [historical()], pendingUntil: 'start', clock }
  const line = batch.claims[0].lines[0]
  const run = (row, dryRun) => importClaims({
    ...store, transaction: work => store.transaction(tx => work({ ...tx, busy: async () => [row] })),
  }, { ...batch, dryRun })
  for (const dryRun of [true, false]) {
    for (const patch of [{ units: -1 }, { blockedEnd: NaN }, { resource: 'other' }, { expiresAt: NaN }])
      await assert.rejects(run({ ...line, ...patch }, dryRun), { code: 'invalid_occupancy', status: 503 })
    await assert.rejects(run({ ...line, expiresAt: clock() + 1 }, dryRun), { code: 'import_conflict' })
    assert.equal(store.inspect().claims.size, 0)
    assert.equal((await run({ ...line, expiresAt: clock() }, dryRun)).planned, 1)
  }
})

test('grid starts at the intersection and applies to checks, holds, moves and conversion', async () => {
  const seed = catalog()
  const hours = structuredClone(seed.resources[0].schedules)
  for (const shift of hours[0].recurringSlots) shift.startTime = '09:05'
  seed.resources[2].schedules = hours
  const storage = memoryStorage(seed)
  const options = { storage, actor: 'customer', clock }
  const api = createReservationEngine(options)
  const staff = createReservationEngine({ ...options, allowOffGrid: true })
  const slots = await api.availability.search(query)
  assert.deepEqual([...new Set(slots.map(s => s.startTime))].slice(0, 2), [at('09:05'), at('09:20')])
  const off = at('09:15')
  assert.deepEqual(await api.availability.check(check(off)), { available: false, reason: 'off_grid' })
  for (const group of [api.holds, api.bookings]) {
    await assert.rejects(group.create(command('invalid', off)), { code: 'off_grid' })
  }
  const { id, revision } = await staff.holds.create(command('manual', off))
  const convert = { ...command('convert', off), id, revision }
  await assert.rejects(api.holds.convert(convert), { code: 'off_grid' })
  const receipt = await staff.holds.convert(convert)
  await assert.rejects(api.bookings.reschedule({ ...command('move', at('11:00')), id,
    revision: receipt.revision }), { code: 'off_grid' })
})

test('custom grid and notBefore filter before the first and summary projections', async () => {
  const api = createReservationEngine({ storage: memoryStorage(catalog()), actor: 'a', clock, settings: { slotStepMinutes: 20 },
    policies: { booking: [{ code: 'salon', allows: ({ allocations }) => allocations.every(a => a.startTime >= at('11:00')) }] } })
  assert.equal((await api.availability.search({ ...query, projection: 'first' }))[0].startTime, at('11:00'))
  const range = { ...query, notBefore: at('15:21') }
  const [day] = await api.availability.search({ ...range, projection: 'summary' })
  assert.deepEqual(day, { date: query.range.from, slotCount: 2, firstAvailableAt: at('15:40') })
  assert.equal((await api.availability.check(check(at('15:30')))).reason, 'off_grid')
  assert.equal((await api.availability.check(check(at('15:40')))).available, true)
})

test('expired pending claims cannot move by default and transition vetoes see the locked claim', async () => {
  let now = clock()
  const options = { storage: memoryStorage(catalog()), clock: () => now, actor: 'a', settings: { pendingUntil: 'start' } }
  const e = createReservationEngine(options)
  const { id, revision } = await e.bookings.create(command('new', at('09:00')))
  now = Date.parse(at('09:01'))
  const move = { id, revision, ...command('move', at('11:00')) }
  await assert.rejects(e.bookings.reschedule(move), { code: 'pending_expired' })
  const staff = createReservationEngine({ ...options, allowExpiredReschedule: true,
    policies: {
      transition: [{ code: 'move_only', allows: ({ claim, action, nowMs }) =>
        action === 'reschedule' && claim.revision === revision && nowMs === now }],
    } })
  await assert.rejects(staff.bookings.cancel({ id, revision, key: 'x' }), { code: 'transition_denied' })
  const next = await staff.bookings.reschedule(move)
  assert.equal(next.revision, 2)
  assert.deepEqual(await staff.bookings.reschedule(move), next)
})

test('import rejects missing claims and allocations before a transaction', async () => {
  const storage = { transaction: () => assert.fail('unexpected transaction') }
  for (const claims of [Array(1), [{ ...historical(), lines: Array(1) }]]) {
    await assert.rejects(importClaims(storage, { claims, pendingUntil: 'end' }), { code: 'invalid_input' })
  }
})

test('import is atomic, checks future capacity and keeps historical windows without emitting events', async () => {
  const storage = memoryStorage(catalog())
  const one = historical()
  const two = historical('other')
  const opts = { claims: [one, two], pendingUntil: 'start', clock }
  for (const dryRun of [true, false]) {
    await assert.rejects(importClaims(storage, { ...opts, dryRun }), { code: 'import_conflict' })
    assert.equal(storage.inspect().claims.size, 0)
  }
  two.status = 'pending'
  const later = { ...opts, clock: () => Date.parse(at('09:00')), dryRun: false }
  assert.equal((await importClaims(storage, later)).inserted, 2)
  assert.equal((await storage.claim('other')).expiresAt, Date.parse(at('09:00')))
  assert.equal((await storage.claim('old')).lines[0].blockedEnd, Date.parse(at('09:40')))
  assert.equal(storage.inspect().events.length, 0)
  assert.equal(storage.inspect().commands.size, 0)
  one.lines[0].resource = 'missing'
  await assert.rejects(importClaims(storage, later), { code: 'unknown_resource_or_service' })
  one.lines[0].blockedEnd = Date.parse(at('09:01'))
  await assert.rejects(importClaims(storage, later), { code: 'invalid_import_window' })
})
