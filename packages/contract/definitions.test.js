import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createReserve } from '@akariworks/reserve'
import { importClaims } from '@akariworks/reserve/admin'
import { bookingWindowPolicy } from '@akariworks/reserve/extensions'
import { memoryStorage } from '@akariworks/reserve-testing'
import { catalog, clock, query, stage, visits, historical } from './fixtures.js'

const context = { scope: 'alpha', principal: 'customer', offering: 'bundle' }
const at = (time) => '2032-01-05T' + time + 'Z'
const single = { key: 'exam', serviceId: 'visit', resources: { anyOf: ['staff0'] } }
const bundle = {
  id: 'bundle',
  version: 1,
  steps: [
    single,
    {
      key: 'scan',
      serviceId: 'other',
      resources: { allOf: ['staff1'] },
      after: 'exam',
      maxGapMinutes: 15,
    },
  ],
}
const { range } = query
const scope = (store, definitions = [bundle], config = {}) =>
  createReserve({ storage: () => store, clock, definitions, ...config })
const proposed = (time = '10:15') =>
  visits([stage, { service: 'other', resource: 'staff1', startTime: at(time) }])
const ref = ({ id, revision }) => ({ id, revision })

test('definitions are trusted, validated once, private and required across all paths', async () => {
  const reads = []
  const store = memoryStorage({ ...catalog(), onRead: (key) => reads.push(key) })
  const config = structuredClone(bundle)
  const reserve = scope(store, [config])
  config.steps[1].maxGapMinutes = 240
  assert.throws(() => scope(store, []), { code: 'invalid_definition' })
  assert.throws(() => scope(store, [bundle, bundle]), { code: 'duplicate_definition' })
  assert.throws(() => scope(store, [{ ...bundle, steps: [{ ...single, after: 'exam' }] }]), {
    code: 'invalid_dependency',
  })
  assert.throws(() => reserve.forRequest({ ...context, offering: undefined }), {
    code: 'offering_required',
  })
  assert.throws(() => reserve.forRequest({ ...context, offering: 'other' }), {
    code: 'unknown_offering',
  })
  const api = reserve.forRequest(context)
  const offers = await api.availability.findPlans({ range, limit: 3 })
  assert.deepEqual(reads, ['services', 'resources', 'busy'])
  assert.deepEqual(offers[0].plan.definition, { id: 'bundle', version: 1 })
  assert.deepEqual(
    offers[0].plan.steps.map((s) => s.id),
    ['exam', 'scan'],
  )
  const steps = proposed().steps.map((s) => ({
    id: s.id,
    serviceId: s.serviceId,
    resources: { allOf: s.resourceIds },
  }))
  const narrowed = await api.availability.findPlans({
    range,
    steps: [steps[0], { ...steps[1], minGapMinutes: 30 }],
  })
  assert.deepEqual(narrowed, [])
  assert.deepEqual(await api.availability.search(query), [])
  const changed = proposed()
  changed.steps[1].serviceId = 'visit'
  const other = proposed()
  other.steps[1].resourceIds = ['staff0']
  for (const plan of [proposed('13:00'), visits([stage]), changed, other]) {
    assert.equal((await api.availability.evaluate({ plan })).reason, 'definition_mismatch')
    for (const group of [api.holds, api.bookings])
      await assert.rejects(group.create({ plan, key: 'book' }), { code: 'definition_mismatch' })
  }
  assert.equal(store.inspect().events.length, 0)
  const booking = await api.bookings.create({ key: 'book', plan: proposed() })
  assert.deepEqual((await store.claim(booking.id)).bindings, [
    { key: 'exam', stepId: 'visit-0' },
    { key: 'scan', stepId: 'visit-1' },
  ])
  const different = scope(store, [bundle, { ...bundle, id: 'other' }]).forRequest({
    ...context,
    offering: 'other',
  })
  await assert.rejects(different.bookings.get({ id: booking.id }), { code: 'not_found' })
  await assert.rejects(
    different.availability.findPlans({ range, excludeReservationId: booking.id }),
    { code: 'not_found' },
  )
  await assert.rejects(different.bookings.cancel({ ...ref(booking), key: 'cancel' }), {
    code: 'not_found',
  })
  const move = { ...ref(booking), plan: proposed('12:00') }
  await assert.rejects(api.bookings.previewReschedule(move), { code: 'definition_mismatch' })
  await assert.rejects(api.bookings.reschedule({ ...move, key: 'move' }), {
    code: 'definition_mismatch',
  })
  assert.equal(store.inspect().events.length, 1)
})

test('version pinning survives offer edits, deployment, replay, conversion and moves', async () => {
  const store = memoryStorage(catalog())
  const api = scope(store).forRequest(context)
  const input = { plan: proposed(), key: 'hold' }
  const hold = await api.holds.create(input)
  const saved = (await store.claim(hold.id)).plan
  assert.deepEqual(saved.definition, { id: 'bundle', version: 1 })
  const next = { ...bundle, version: 2, steps: [single] }
  const current = scope(store, [next, bundle]).forRequest(context)
  assert.deepEqual(await current.holds.create(input), hold)
  await assert.rejects(current.holds.create({ ...input, plan: saved }), { code: 'key_reused' })
  await assert.rejects(current.bookings.create({ plan: saved, key: 'new' }), {
    code: 'definition_changed',
  })
  await assert.rejects(current.bookings.create({ ...input, key: 'new' }), {
    code: 'definition_mismatch',
  })
  const purchase = await current.holds.convert({ ...ref(hold), key: 'purchase' })
  const move = { ...ref(purchase), startTime: at('11:00') }
  assert.deepEqual(
    (await current.bookings.previewReschedule(move)).plan.definition,
    saved.definition,
  )
  const moved = await current.bookings.reschedule({ ...move, key: 'move' })
  const [offer] = await current.availability.findPlans({ range, excludeReservationId: moved.id })
  assert.deepEqual(offer.plan.definition, saved.definition)
  assert.equal(offer.plan.steps.length, 2)
  const [fresh] = await current.availability.search({ ...query, projection: 'first' })
  assert.equal(fresh.plan.definition.version, 2)
  assert.equal((await current.availability.evaluate({ plan: fresh.plan })).available, true)
  const retired = scope(store, [next]).forRequest(context)
  await assert.rejects(
    retired.bookings.previewReschedule({ ...ref(moved), startTime: at('13:00') }),
    { code: 'definition_unavailable' },
  )
  await retired.bookings.cancel({ ...ref(moved), key: 'cancel' })
})

test('parallel dependencies and total duration use actual ends, including implicit durations', async () => {
  const definition = {
    ...bundle,
    maxTotalDurationMinutes: 60,
    steps: [
      single,
      {
        key: 'scan',
        serviceId: 'other',
        resources: { allOf: ['staff1'] },
        parallelWith: 'exam',
      },
    ],
  }
  const api = scope(memoryStorage(catalog()), [definition]).forRequest(context)
  const [offer] = await api.availability.findPlans({ range })
  assert.equal(offer.plan.steps[0].startTime, offer.plan.steps[1].startTime)
  assert.equal((await api.availability.evaluate({ plan: proposed('09:00') })).available, true)
  assert.equal(
    (await api.availability.evaluate({ plan: proposed() })).reason,
    'definition_mismatch',
  )
  const shorter = scope(memoryStorage(catalog()), [
    { ...definition, maxTotalDurationMinutes: 59 },
  ]).forRequest(context)
  assert.deepEqual(await shorter.availability.findPlans({ range }), [])
  await assert.rejects(shorter.holds.create({ plan: proposed('09:00'), key: 'hold' }), {
    code: 'definition_mismatch',
  })
})

test('missing, old, partial and unbounded calendars fail closed. Release needs no provider', async () => {
  const seed = catalog()
  seed.services[0].bufferTimeBefore = 15
  const store = memoryStorage(seed)
  const reserve = scope(store, [
    { ...bundle, requiredCalendars: [{ code: 'clinic', maxAgeMs: 1000 }] },
  ])
  const snapshot = { code: 'clinic', version: '1', asOf: clock(), maxAgeMs: 60000, intervals: [] }
  const complete = { ...snapshot, coverage: 'complete' }
  const input = { plan: proposed(), key: 'hold' }
  for (const providers of [
    [],
    [snapshot],
    [{ ...complete, asOf: clock() - 1001 }],
    [{ ...snapshot, coverage: { from: Date.parse(at('09:00')), to: Date.parse(at('12:00')) } }],
  ]) {
    const api = reserve.forRequest({ ...context, providers })
    await assert.rejects(api.availability.findPlans({ range }), { code: 'calendar_unavailable' })
    await assert.rejects(api.holds.create(input), { code: 'calendar_unavailable' })
  }
  const api = reserve.forRequest({ ...context, providers: [complete] })
  const hold = await api.holds.create(input)
  const offline = reserve.forRequest(context)
  assert.deepEqual(await offline.holds.create(input), hold)
  await assert.rejects(offline.holds.convert({ ...ref(hold), key: 'buy' }), {
    code: 'calendar_unavailable',
  })
  await offline.holds.release({ ...ref(hold), key: 'free' })
})

test('hold expiry is the first ineligible millisecond. Exclusion rechecks notice after reading', async () => {
  for (const tick of [0, 1]) {
    let now = Date.parse(at('07:59'))
    const api = scope(memoryStorage(catalog()), [bundle], {
      clock: () => now,
      policies: { booking: [bookingWindowPolicy({ minimumNoticeMinutes: 60 })] },
    }).forRequest(context)
    const hold = await api.holds.create({ key: 'hold', plan: proposed() })
    assert.equal(hold.expiresAt, Date.parse(at('08:00')) + 1)
    now = Date.parse(at('08:00')) + tick
    const purchase = api.holds.convert({ ...ref(hold), key: 'buy' })
    if (tick) await assert.rejects(purchase, { code: 'hold_mismatch' })
    else assert.equal((await purchase).status, 'pending')
  }
  let now = Date.parse(at('07:59'))
  let advance = false
  const store = memoryStorage({
    ...catalog(),
    onRead(key) {
      if (advance && key === 'busy') now = Date.parse(at('08:01'))
    },
  })
  const api = scope(store, [bundle], {
    clock: () => now,
    constraints: { rescheduleNoticeMinutes: 60 },
  }).forRequest(context)
  const { id } = await api.bookings.create({ plan: proposed(), key: 'book' })
  advance = true
  await assert.rejects(api.availability.evaluate({ plan: proposed(), excludeReservationId: id }), {
    code: 'notice_required',
  })
})

test('quota counts claims once, ignores expired holds, supports replacement, and protects imports', async () => {
  const store = memoryStorage(catalog())
  let now = clock()
  const api = scope(store, [bundle], {
    clock: () => now,
    constraints: { maxActivePerOwner: 1 },
  }).forRequest(context)
  const hold = await api.holds.create({ key: 'hold', plan: proposed() })
  assert.deepEqual(await api.availability.findPlans({ range }), [])
  now = hold.expiresAt
  const booking = await api.bookings.create({ plan: proposed(), key: 'book' })
  const moved = await api.bookings.reschedule({
    ...ref(booking),
    key: 'move',
    startTime: at('12:00'),
  })
  const claims = [{ ...historical(), actor: context.principal }]
  await assert.rejects(
    importClaims(store, {
      clock: () => now,
      claims,
      pendingUntil: 'end',
      maxActivePerOwner: 1,
      dryRun: false,
    }),
    { code: 'owner_limit' },
  )
  assert.equal(await store.claim('old'), undefined)
  await api.bookings.cancel({ ...ref(moved), key: 'cancel' })
  const result = await importClaims(store, {
    clock: () => now,
    claims,
    pendingUntil: 'end',
    maxActivePerOwner: 1,
    dryRun: false,
  })
  assert.equal(result.inserted, 1)
  assert.deepEqual(await api.availability.findPlans({ range }), [])
  now = Date.parse(at('09:30'))
  assert.ok((await api.availability.findPlans({ range })).length)
})

test('historical allocations can explicitly distinguish parallel steps sharing a pool', async () => {
  const seed = catalog()
  seed.resources.at(-1).quantity = 2
  const source = memoryStorage(seed)
  const api = createReserve({ storage: () => source, clock }).forRequest({
    scope: 'a',
    principal: 'one',
  })
  const plan = visits([stage, { ...stage, resource: 'staff1' }])
  const saved = await api.bookings.create({ plan, key: 'both' })
  const { actor, id, lines, status } = await source.claim(saved.id)
  const legacy = lines.map(({ required, role, ...line }) => line)
  const input = {
    claims: [{ id, actor, status, lines: legacy }],
    clock,
    pendingUntil: 'end',
    dryRun: false,
  }
  const target = memoryStorage(seed)
  assert.equal((await importClaims(target, input)).inserted, 1)
  assert.equal((await importClaims(target, input)).unchanged, 1)
  assert.deepEqual(
    (await target.claim(id)).lines.map((l) => l.stepId),
    lines.map((l) => l.stepId),
  )
  delete legacy[0].stepId
  await assert.rejects(importClaims(memoryStorage(seed), input), { code: 'duplicate_allocation' })
})

test('fixed summaries, full planner and direct writes agree on server selection and span', async () => {
  const definition = { ...bundle, steps: [single], maxTotalDurationMinutes: 60 }
  const api = scope(memoryStorage(catalog()), [definition]).forRequest(context)
  const slots = await api.availability.search(query)
  const [day] = await api.availability.search({ ...query, projection: 'summary' })
  const plans = await api.availability.findPlans({ range, limit: 100 })
  assert.equal(slots.length, 29)
  assert.equal(day.slotCount, slots.length)
  assert.deepEqual(
    plans.map((p) => p.startTime),
    slots.map((p) => p.startTime),
  )
  for (const offer of [...slots, ...plans]) {
    assert.deepEqual(offer.plan.steps[0].resourceIds, ['staff0'])
    assert.equal((await api.availability.evaluate({ plan: offer.plan })).available, true)
    const fresh = scope(memoryStorage(catalog()), [definition]).forRequest(context)
    await fresh.bookings.create({ key: 'first', plan: offer.plan })
  }
  const tooShort = scope(memoryStorage(catalog()), [
    { ...definition, maxTotalDurationMinutes: 59 },
  ]).forRequest(context)
  assert.deepEqual(await tooShort.availability.search(query), [])
  assert.equal(
    (await tooShort.availability.evaluate({ plan: visits([stage]) })).reason,
    'definition_mismatch',
  )
})

test('policy diagnostics are retained for the host and kept out of the public result', async () => {
  const api = scope(memoryStorage(catalog()), [bundle], {
    policies: { booking: [{ code: 'internal_reason', allows: () => false }] },
  }).forRequest(context)
  const plan = proposed()
  assert.deepEqual(await api.availability.evaluate({ plan }), {
    available: false,
    reason: 'policy_denied',
  })
  await assert.rejects(api.holds.create({ key: 'hold', plan }), (error) => {
    assert.equal(error.status, 422)
    assert.equal(error.cause.policy, 'internal_reason')
    assert.doesNotMatch(JSON.stringify(error), /internal_reason/)
    return true
  })
})
