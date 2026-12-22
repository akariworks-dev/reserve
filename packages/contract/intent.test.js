import assert from 'node:assert/strict'
import test from 'node:test'
import { effectiveStatus } from '@akariworks/reserve/storage'
import { importClaims, validateCatalog } from '@akariworks/reserve/admin'
import { createReservationEngine } from '@akariworks/reserve/adapter'
import { memoryStorage } from '@akariworks/reserve-testing'
import { catalog, clock, historical, query, stage, visits } from './fixtures.js'

const ref = ({ id, revision }) => ({ id, revision })
const at = hhmm => '2032-01-05T' + hhmm + ':00.000Z'
const step = { id: 'one', serviceId: 'visit', startTime: at('09:00'), resourceIds: ['staff0'] }
const second = { ...step, id: 'two', resourceIds: ['staff1'] }
const team = { ...step, resourceIds: [...step.resourceIds, ...second.resourceIds, 'pool'] }
const exact = { serviceId: 'visit', resourceIds: ['staff0'], startTime: at('09:00') }
function setup(seed = catalog(), opts = {}) {
  const storage = memoryStorage(seed)
  return { storage, ...createReservationEngine({ storage, actor: 'owner', clock, ...opts }) }
}

test('one shared step consumes a required pool once, simultaneous independent steps consume it twice', async () => {
  const api = setup()
  await assert.rejects(api.holds.create({ plan: { steps: [step, second] }, key: 'independent' }), { code: 'slot_taken' })
  const held = await api.holds.create({ plan: { steps: [team] }, key: 'team' })
  const reordered = { ...team, resourceIds: team.resourceIds.toReversed() }
  assert.deepEqual(await api.holds.create({ plan: { steps: [reordered] }, key: 'team' }), held)
  const saved = await api.storage.claim(held.id)
  assert.deepEqual(saved.plan.steps[0].resourceIds, ['pool', 'staff0', 'staff1'])
  assert.equal(saved.lines.length, 3)
  assert.ok(saved.lines.every(l => l.stepId === 'one'))
  await assert.rejects(api.holds.convert({ ...ref(held), key: 'buy', plan: { steps: [step] } }), { code: 'hold_mismatch' })
  await api.holds.convert({ ...ref(held), key: 'buy', plan: { steps: [reordered] } })
  const seed = catalog()
  seed.resources[2].quantity = 2
  const parallel = setup(seed)
  const receipt = await parallel.bookings.create({ plan: { steps: [step, second] }, key: 'both' })
  const pool = (await parallel.storage.claim(receipt.id)).lines.filter(l => l.resource === 'pool')
  assert.deepEqual(pool.map(l => l.stepId), ['one', 'two'])
})

test('shorthand conversion and moves recheck trusted permissions and preserve overrides and elapsed offsets', async () => {
  const seed = catalog()
  seed.services[0].durationOverride = { min: 30, max: 90 }
  seed.services[1].durationType = 'flexible'
  const api = setup(seed, { allowDurationOverride: true, settings: { pendingUntil: 'start', rescheduleStatus: 'pending' } })
  const guest = createReservationEngine({ storage: api.storage, actor: 'owner', clock })
  const steps = [
    { ...step, durationMinutes: 45 },
    { ...second, serviceId: 'other', startTime: at('10:00'), endTime: at('11:30') },
  ]
  const held = await api.holds.create({ plan: { steps }, key: 'hold' })
  const buy = { ...ref(held), key: 'buy' }
  await assert.rejects(guest.holds.convert(buy), { code: 'duration_forbidden' })
  const created = await api.holds.convert(buy)
  assert.deepEqual(await api.holds.convert(buy), created)
  const confirmed = await api.bookings.confirm({ ...ref(created), key: 'confirm' })
  const move = { ...ref(confirmed), startTime: at('11:00') }
  await assert.rejects(guest.bookings.previewReschedule(move), { code: 'duration_forbidden' })
  const before = api.storage.inspect()
  const preview = await api.bookings.previewReschedule(move)
  assert.deepEqual(api.storage.inspect(), before)
  assert.equal(preview.status, 'pending')
  assert.equal(preview.expiresAt, Date.parse(at('11:00')))
  assert.equal(preview.plan.steps[0].durationMinutes, 45)
  assert.equal(preview.plan.steps[1].endTime, at('13:30'))
  const moved = await api.bookings.reschedule({ ...move, key: 'move' })
  const saved = await api.storage.claim(moved.id)
  assert.deepEqual(saved.plan, preview.plan)
  assert.equal(saved.lines.find(l => l.resource === 'staff0').endTime, at('11:45'))
  assert.deepEqual(await api.bookings.reschedule({ ...move, key: 'move' }), moved)
  await assert.rejects(api.bookings.previewReschedule(move), { code: 'stale_revision' })
  await assert.rejects(api.bookings.reschedule({ ...move, key: 'move', startTime: at('12:00') }), { code: 'key_reused' })
})

test('saved intentions cannot authorize catalog drift, blocked resources or another owner', async () => {
  const seed = catalog()
  const api = setup(seed)
  const hold = await api.holds.create({ plan: { steps: [step] }, key: 'h' })
  const cmd = { ...ref(hold), key: 'c' }
  const stranger = createReservationEngine({ actor: 'other', storage: api.storage, clock })
  await assert.rejects(stranger.holds.convert(cmd), { code: 'not_found' })
  seed.services[0].duration = 45
  await assert.rejects(api.holds.convert(cmd), { code: 'hold_mismatch' })
  seed.services[0].duration = 60
  seed.resources[0].active = false
  await assert.rejects(api.holds.convert(cmd), { code: 'resource_unavailable' })
  seed.resources[0].active = true
  const visit = await api.holds.convert(cmd)
  const move = { ...ref(visit), startTime: at('11:00') }
  await api.bookings.previewReschedule(move)
  await api.bookings.create({ plan: visits([{ ...stage, startTime: at('11:00') }]), key: 'other' })
  await assert.rejects(api.bookings.reschedule({ ...move, key: 'move' }), { code: 'slot_taken' })
})

test('historical imports require an explicit plan and committed keys bind to the normalized plan', async () => {
  const api = setup()
  const input = { plan: { steps: [team] }, key: 'once' }
  const original = await api.bookings.create(input)
  await api.bookings.cancel({ ...ref(original), key: 'cancel' })
  assert.deepEqual(await api.bookings.create(input), original)
  await assert.rejects(api.bookings.create({ ...input, plan: { steps: [step] } }), { code: 'key_reused' })
  const separate = setup()
  await importClaims(separate.storage, { claims: [historical()], dryRun: false, pendingUntil: 'start', clock })
  const move = { id: 'old', revision: 1, key: 'move' }
  await assert.rejects(separate.bookings.reschedule({ ...move, startTime: at('11:00') }), { code: 'plan_required' })
  await separate.bookings.reschedule({ ...move, plan: { steps: [step] } })
})

test('input rejects mixed forms, duplicate ids, unknown fields, excessive fanout and forged roles', async () => {
  const api = setup()
  for (const bad of [
    { stages: [stage] }, { steps: [step] }, { plan: { steps: [step] }, steps: [step] },
    { plan: { steps: [step, step] } }, { plan: { steps: [{ ...step, foo: true }] } },
    { plan: { steps: [{ ...step, resourceIds: [{ id: 'staff0', admin: true }] }] } },
    { plan: { steps: [{ ...step, resourceIds: ['staff0', 'staff0'] }] } },
    { plan: { steps: [{ ...step, resourceIds: Array.from({ length: 17 }, (_, i) => String(i)) }] } },
    { plan: { steps: [{ ...step, role: 'provider' }] } },
  ]) await assert.rejects(api.bookings.create({ ...bad, key: 'x' }), { status: 400 })
  assert.equal(api.storage.inspect().claims.size, 0)
})

test('roles, buffers and units come from the catalog in all policy paths, including the fixed fast path', async () => {
  const seed = catalog()
  Object.assign(seed.resources[0], { role: 'provider', quantity: 2, capacityMode: 'per-guest' })
  seed.services[0].bufferTimeBefore = 15
  const views = []
  const api = setup(seed, { policies: {
    booking: [{ code: 'buffer', allows: ({ allocations }) => {
      const worker = allocations.find(l => l.role === 'provider')
      assert.ok(Object.isFrozen(worker))
      views.push(worker)
      return worker.blockedStart >= Date.parse(at('09:00'))
    } }],
  } })
  const first = await api.availability.search({
    ...query, guestCount: 2, resources: { anyOf: ['staff0'] }, projection: 'first',
  })
  assert.equal(first[0].startTime, at('09:15'))
  assert.equal((await api.availability.check({ ...exact, guestCount: 2 })).reason, 'policy_denied')
  await assert.rejects(api.bookings.create({ key: 'x', plan: { steps: [{ ...step, guestCount: 2 }] } }), { code: 'policy_denied' })
  assert.ok(views.every(v => v.units === 2 && v.blockedStart === Date.parse(v.startTime) - 900000))
  assert.equal(views.at(-1).stepId, 'one')
})

test('explicit availability modes agree on search, check and command while old catalog defaults remain usable', async () => {
  const seed = catalog()
  const [worker, , room] = seed.resources
  room.schedules = worker.schedules
  worker.schedules = []
  worker.services = []
  const api = setup(seed)
  const q = { ...query, resources: { anyOf: ['staff0'] } }
  assert.equal((await api.availability.search(q)).length, 29)
  async function closed(reason) {
    assert.deepEqual(await api.availability.search(q), [])
    assert.equal((await api.availability.check(exact)).reason, reason)
    await assert.rejects(api.bookings.create({ key: 'book', plan: { steps: [step] } }), { code: reason })
  }
  worker.scheduleMode = 'required'
  await closed('outside_schedule')
  worker.schedules = room.schedules
  room.scheduleMode = 'capacity-only'
  room.schedules = [{ scheduleType: 'manual', manualSlots: [] }]
  worker.serviceAccess = 'selected'
  await closed('resource_unavailable')
  worker.services = ['visit']
  room.serviceAccess = 'none'
  await closed('resource_unavailable')
  room.serviceAccess = 'all'
  validateCatalog(seed)
  await api.bookings.create({ key: 'book', plan: { steps: [step] } })
})

test('preview respects move notice, expiry and transition policies, anyOf honors host priority', async () => {
  let now = Date.parse(at('08:45'))
  const api = setup(catalog(), { clock: () => now, settings: { pendingUntil: 'start' }, constraints: { rescheduleNoticeMinutes: 60 } })
  const [first] = await api.availability.search({
    ...query, projection: 'first', resources: { anyOf: ['staff1', 'staff0'] },
  })
  assert.deepEqual(first.resources, ['staff1'])
  const claim = await api.bookings.create({ plan: { steps: [step] }, key: 'a' })
  const move = { ...ref(claim), startTime: at('11:00') }
  const denied = createReservationEngine({
    storage: api.storage, actor: 'owner', clock: () => now,
    policies: {
      transition: [{ code: 'move_check', allows: ({ claim, proposed }) => {
        assert.equal(claim.lines[0].startTime, at('09:00'))
        assert.equal(proposed.lines[0].startTime, at('11:00'))
        return false
      } }],
    },
  })
  for (const [engine, code] of [[denied, 'transition_denied'], [api, 'notice_required']]) {
    await assert.rejects(engine.bookings.previewReschedule(move), { code })
    await assert.rejects(engine.bookings.reschedule({ ...move, key: 'move' }), { code })
  }
  now = claim.expiresAt
  assert.equal(effectiveStatus(claim, now), 'expired')
  await assert.rejects(api.bookings.previewReschedule(move), { code: 'pending_expired' })
  await assert.rejects(api.availability.check({ ...exact, excludeReservationId: claim.id }), { code: 'pending_expired' })
})

test('a time-only move requires a new explicit plan when catalog duration or pools change', async () => {
  const seed = catalog()
  const api = setup(seed)
  const claim = await api.bookings.create({ key: 'one', plan: { steps: [step] } })
  const input = { ...ref(claim), startTime: at('10:00') }
  seed.services[0].duration = 45
  await assert.rejects(api.bookings.previewReschedule(input), { code: 'catalog_changed' })
  seed.services[0].duration = 60
  seed.services[0].requiredResources = []
  await assert.rejects(api.bookings.reschedule({ ...input, key: 'move' }), { code: 'catalog_changed' })
  await api.bookings.reschedule({ ...ref(claim), key: 'move', plan: { steps: [{ ...step, startTime: input.startTime }] } })
})

test('policies see the same resource order for implicit and explicit pools on all input forms', async () => {
  const api = setup(catalog(), { policies: {
    booking: [{ code: 'worker_first',
      allows: ({ allocations }) => allocations.map(l => l.resource).join(',') === 'staff0,staff1,pool' &&
        allocations[2].required === true,
    }],
  } })
  const allOf = ['pool', 'staff1', 'staff0']
  const [offer] = await api.availability.search({ ...query, resources: { allOf }, projection: 'first' })
  assert.equal(offer.startTime, stage.startTime)
  assert.equal((await api.availability.check({ ...exact, resourceIds: allOf })).available, true)
  const held = await api.holds.create({ key: 'team', plan: { steps: [{ ...team, resourceIds: offer.resources }] } })
  await api.holds.convert({ ...ref(held), key: 'convert', plan: { steps: [{ ...team, resourceIds: team.resourceIds.slice(0, 2) }] } })
  await api.bookings.create({ key: 'later', plan: { steps: [{ ...team, startTime: at('10:00') }] } })
})

test('buffered pool demand matches a minute-by-minute count and locked checkout', async () => {
  const seed = catalog(3)
  Object.assign(seed.resources.at(-1), { capacityMode: 'per-guest', quantity: 4 })
  Object.assign(seed.services[0], { bufferTimeBefore: 5, bufferTimeAfter: 10 })
  seed.services[1].requiredResources = ['pool']
  const session = async () => {
    const api = setup(seed)
    await api.bookings.create({ key: 'existing', plan: { steps: [
      { ...step, serviceId: 'other', resourceIds: ['staff2'], startTime: at('10:00'), guestCount: 2 },
    ] } })
    return api
  }
  const time = minute => new Date(Date.parse(at('09:00')) + minute * 60000).toISOString()
  const api = await session()
  for (const gap of [0, 15, 30]) {
    const offers = await api.availability.findPlans({
      range: query.range, limit: 100,
      steps: [
        { id: step.id, serviceId: 'visit', resources: { allOf: step.resourceIds }, guestCount: 2 },
        { id: second.id, serviceId: 'visit', resources: { allOf: second.resourceIds },
          minGapMinutes: gap, maxGapMinutes: gap },
      ],
    })
    const expected = []
    for (let a = 0; a + 120 + gap <= 480; a += 15) {
      const b = a + 60 + gap
      let peak = 0
      for (let t = a - 5; t < b + 70; t++) {
        const used = (t >= 60 && t < 120 ? 2 : 0) + (t < a + 70 ? 2 : 0) + (t >= b - 5 ? 1 : 0)
        peak = Math.max(peak, used)
      }
      const plan = { steps: [
        { ...step, startTime: time(a), guestCount: 2 }, { ...second, startTime: time(b) },
      ] }
      const decision = await api.availability.evaluate({ plan })
      const checkout = (await session()).bookings.create({ key: 'new', plan })
      if (peak <= 4) {
        expected.push(time(a))
        assert.deepEqual(decision, { available: true })
        await checkout
      } else {
        assert.deepEqual(decision, { available: false, reason: 'slot_taken' })
        await assert.rejects(checkout, { code: 'slot_taken' })
      }
    }
    assert.deepEqual(offers.map(row => row.startTime), expected)
  }
})
