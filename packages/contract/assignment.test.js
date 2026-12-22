import assert from 'node:assert/strict'
import test from 'node:test'
import { createReserve } from '@akariworks/reserve'
import { memoryStorage } from '@akariworks/reserve-testing'
import { catalog, clock, query } from './fixtures.ts'

const ref = { id: 'consultation', version: 1 }
const autoAssign = 'doctor'
const request = { scope: 'test', principal: 'patient', offering: ref.id }
const team = ['staff0', 'staff1', 'staff2']
function setup(
  assignment,
  { seed = catalog(3), extra = [], resources = { anyOf: team }, ...config } = {},
) {
  const store = memoryStorage(seed)
  const definition = {
    ...ref,
    steps: [{ key: autoAssign, serviceId: 'other', resources, assignment }, ...extra],
  }
  const reserve = createReserve({
    clock,
    storage: () => store,
    definitions: [definition],
    ...config,
  })
  const api = reserve.forRequest(request)
  async function who(receipt) {
    return (await api.bookings.get({ id: receipt.id })).plan.steps[0].resourceIds[0]
  }
  return { api, store, who, reserve }
}

function input(hour, key, person = team[0]) {
  const startTime = new Date(Date.UTC(2032, 0, 5, hour)).toISOString()
  return {
    key,
    autoAssign,
    plan: {
      definition: ref,
      steps: [{ id: 'user-id', serviceId: 'other', resourceIds: [person], startTime }],
    },
  }
}

for (const strategy of ['round-robin', 'least-loaded']) {
  test(
    strategy + ' distributes 12 appointments equally, preserving intent and daily isolation',
    async () => {
      const seed = catalog(3)
      seed.services[1].duration = 30
      const { api, store, who } = setup(strategy, { seed })
      const people = []
      for (let i = 0; i < 12; i++) {
        const command = input(9 + Math.floor(i / 2), 'key' + i)
        if (i % 2)
          command.plan.steps[0].startTime = command.plan.steps[0].startTime.replace(':00:', ':30:')
        const saved = await api.bookings.create(command)
        people.push(await who(saved))
        assert.deepEqual(await api.bookings.create(command), saved)
        assert.equal(command.plan.steps[0].resourceIds[0], 'staff0')
        await assert.rejects(api.bookings.create({ key: command.key, plan: command.plan }), {
          code: 'key_reused',
        })
      }
      assert.deepEqual(people, [...team, ...team, ...team, ...team])
      assert.equal(store.inspect().events.length, 12)
      await api.bookings.create(input(16, 'last'))
      assert.equal(await who(await api.bookings.create(input(33, 'tomorrow'))), 'staff0')
    },
  )
}

test('round-robin counts allocations, least-loaded compares occupied unit time', async () => {
  for (const strategy of ['round-robin', 'least-loaded']) {
    const seed = catalog(3)
    seed.services[1].durationOverride = { min: 30, max: 90 }
    const { reserve, who } = setup(strategy, { seed })
    const api = reserve.forRequest({ ...request, grants: { allowDurationOverride: true } })
    for (const [i, person] of team.entries()) {
      const { key, plan } = input(9, 'fixed' + i, person)
      plan.steps[0].durationMinutes = [90, 30, 60][i]
      assert.equal(await who(await api.bookings.create({ key, plan })), person)
    }
    const next = await api.bookings.create(input(12, 'next'))
    assert.equal(await who(next), strategy === 'round-robin' ? 'staff0' : 'staff1')
  }
})

test('delegated holds survive conversion, but release, expiry and cancellation restore load', async () => {
  let now = clock()
  const { api, who, store } = setup('round-robin', { clock: () => now })
  const first = await api.holds.create(input(9, 'hold'))
  const second = await api.holds.create(input(11, 'second'))
  const change = ({ id, revision }, key) => ({ id, revision, key })
  const booking = await api.holds.convert(change(second, 'buy'))
  assert.equal(await who(booking), 'staff1')
  assert.equal((await store.claim(booking.id)).lines[0].resource, 'staff1')
  await api.holds.release(change(first, 'release'))
  const held = await api.holds.create(input(10, 'again'))
  assert.equal((await store.claim(held.id)).lines[0].resource, 'staff1')
  await api.bookings.cancel(change(booking, 'cancel'))
  now = held.expiresAt
  assert.equal(await who(await api.bookings.create(input(10, 'after'))), 'staff0')
})

test('only the delegated step can change, including after a veto and parallel conflict', async () => {
  const { api, store } = setup('least-loaded', {
    extra: [
      {
        key: 'assistant',
        serviceId: 'visit',
        resources: { allOf: ['staff1'] },
        parallelWith: 'doctor',
      },
    ],
    policies: {
      booking: [
        {
          code: 'skills',
          allowsSelection: ({ index, resourceIds }) => index !== 0 || resourceIds[0] !== 'staff0',
          allows: ({ steps }) => steps.length === 2,
        },
      ],
    },
  })
  const cmd = input(9, 'test')
  cmd.plan.steps.push({
    id: 'doctor',
    serviceId: 'visit',
    resourceIds: ['staff1'],
    startTime: cmd.plan.steps[0].startTime,
  })
  const named = { plan: cmd.plan, key: 'named' }
  await assert.rejects(api.bookings.create(named), { code: 'policy_denied' })
  const saved = await api.bookings.create(cmd)
  const claim = await store.claim(saved.id)
  assert.deepEqual(
    claim.plan.steps.map((s) => s.resourceIds),
    [['staff2'], ['staff1']],
  )
  assert.deepEqual(
    claim.lines.map((l) => l.resource),
    ['staff2', 'staff1', 'pool'],
  )
  assert.deepEqual(claim.bindings, [
    { key: 'doctor', stepId: 'user-id' },
    { key: 'assistant', stepId: 'doctor' },
  ])
  assert.equal(store.inspect().events.length, 1)
})

test('assignment rejects untrusted choices and stale or missing consent', async () => {
  assert.throws(() => setup('random'), { code: 'invalid_assignment' })
  assert.throws(() => setup('least-loaded', { resources: { allOf: team } }), {
    code: 'invalid_assignment',
  })
  const { api, store } = setup('round-robin')
  const cmd = input(9, 'x')
  for (const key of ['user-id', true, null, {}])
    await assert.rejects(api.holds.create({ ...cmd, autoAssign: key }), { status: 400 })
  await assert.rejects(api.bookings.create(input(9, 'x', 'pool')), { code: 'definition_mismatch' })
  await assert.rejects(api.bookings.create({ ...cmd, plan: { steps: cmd.plan.steps } }), {
    code: 'invalid_assignment',
  })
  await assert.rejects(
    api.bookings.create({ ...cmd, plan: { ...cmd.plan, definition: { ...ref, version: 2 } } }),
    { code: 'definition_changed' },
  )
  await assert.rejects(setup(undefined).api.bookings.create(cmd), { code: 'invalid_assignment' })
  assert.equal(store.inspect().commands.size, 0)
})

test('a policy failure aborts assignment and an exhausted pool cannot overbook', async () => {
  const { api, store } = setup('least-loaded', {
    policies: {
      booking: [
        {
          code: 'error',
          allows: () => {
            throw Error('offline')
          },
        },
      ],
    },
  })
  await assert.rejects(api.bookings.create(input(9, 'a')), /Booking policy failed/)
  assert.equal(store.inspect().claims.size, 0)
  const next = setup('least-loaded')
  const [offer] = await next.api.availability.findPlans({ range: query.range, limit: 1 })
  const results = await Promise.allSettled(
    [0, 1, 2, 3].map((i) =>
      next.api.bookings.create({ key: 'new' + i, autoAssign, plan: offer.plan }),
    ),
  )
  assert.deepEqual(
    results.map((r) => r.status),
    ['fulfilled', 'fulfilled', 'fulfilled', 'rejected'],
  )
  assert.equal(results[3].reason.code, 'slot_taken')
  assert.equal(next.store.inspect().events.length, 3)
})

test('workload follows the local service day, including visits on different UTC dates', async () => {
  const { reserve, who } = setup('least-loaded')
  const api = reserve.forRequest({ ...request, timezone: 'Pacific/Kiritimati' })
  // 16:00 on the previous local day, then 12:00 and 14:00 on the same local day.
  for (const [hour, expected] of [
    [2, 'staff0'],
    [22, 'staff0'],
    [24, 'staff1'],
  ]) {
    const saved = await api.bookings.create(input(hour, 'time' + hour))
    assert.equal(await who(saved), expected)
  }
})

test('calendar coverage is required for checkout only and external blocks cannot bias rotation', async () => {
  const { reserve, who } = setup('round-robin')
  const from = Date.parse('2032-01-05T09:00Z')
  const to = from + 3600000
  const provider = {
    code: 'calendar',
    version: '1',
    asOf: clock(),
    maxAgeMs: 1000,
    coverage: { from, to },
    intervals: [{ resource: 'staff2', blockedStart: from, blockedEnd: to }],
  }
  const api = reserve.forRequest({ ...request, providers: [provider] })
  assert.equal(await who(await api.bookings.create(input(9, 'first'))), 'staff0')
  await assert.rejects(api.holds.create(input(10, 'late')), { code: 'calendar_unavailable' })
  const blocked = reserve.forRequest({
    ...request,
    providers: [
      { ...provider, intervals: [{ resource: 'staff1', blockedStart: from, blockedEnd: to }] },
    ],
  })
  assert.equal(await who(await blocked.bookings.create(input(9, 'second'))), 'staff2')
})

test('best-fit leaves one person free for a later request spanning two earlier offers', async () => {
  for (const strategy of ['least-loaded', 'best-fit']) {
    const seed = catalog()
    seed.services[1].duration = 30
    const { api, who } = setup(strategy, { seed, resources: query.resources })
    const offers = await api.availability.findPlans({
      range: query.range,
      projection: 'starts',
      limit: 3,
    })
    const command = (i) => ({ plan: offers[i].plan, key: 'offer' + i, autoAssign })
    assert.equal(await who(await api.bookings.create(command(0))), 'staff0')
    const second = await who(await api.bookings.create(command(2)))
    if (strategy === 'least-loaded') {
      assert.equal(second, 'staff1')
      await assert.rejects(api.bookings.create(command(1)), { code: 'slot_taken' })
    } else {
      assert.equal(second, 'staff0')
      const hold = await api.holds.create(command(1))
      assert.deepEqual(await api.holds.create(command(1)), hold)
      const booking = await api.holds.convert({ id: hold.id, revision: hold.revision, key: 'buy' })
      assert.equal(await who(booking), 'staff1')
    }
  }
})

test('best-fit groups consecutive work and balances twelve equal appointments', async () => {
  const seed = catalog(3)
  seed.services[1].duration = 30
  const { api, who, store } = setup('best-fit', { seed })
  const offers = await api.availability.findPlans({
    range: query.range,
    projection: 'starts',
    limit: 24,
  })
  const assigned = []
  for (let i = 0; i < 24; i += 2) {
    const input = { plan: offers[i].plan, key: 'visit' + i, autoAssign }
    const result = await api.bookings.create(input)
    assert.deepEqual(await api.bookings.create(input), result)
    assigned.push(await who(result))
  }
  for (const id of team) assert.equal(assigned.filter((person) => person === id).length, 4)
  for (let i = 0; i < assigned.length; i += 2) assert.equal(assigned[i], assigned[i + 1])
  assert.equal(store.inspect().events.length, 12)
})

test('best-fit compares both sides of the actual shift and includes buffers in the gap threshold', async () => {
  for (const buffer of [0, 15]) {
    const seed = catalog()
    seed.services[1].duration = 30
    seed.services[1].bufferTimeAfter = buffer
    for (const [i, endTime] of ['10:15', '10:30'].entries()) {
      for (const shift of seed.resources[i].schedules[0].recurringSlots) shift.endTime = endTime
    }
    const { api, who } = setup('best-fit', { seed, resources: query.resources })
    const cmd = input(9, 'gap')
    cmd.plan.steps[0].startTime = '2032-01-05T09:30Z'
    // 30 minutes at the end of the second shift just fit an unbuffered visit.
    // With cleanup both tails are short, so prefer the smaller tail.
    assert.equal(await who(await api.bookings.create(cmd)), buffer ? 'staff0' : 'staff1')
  }
})

test('best-fit respects the chosen person, applies policy vetoes and restores space after cancellation', async () => {
  const { api, who, reserve } = setup('best-fit')
  const { plan, key } = input(9, 'named', 'staff1')
  const first = await api.bookings.create({ plan, key })
  const cmd = input(10, 'new')
  const restricted = reserve.forRequest({
    ...request,
    policies: {
      booking: [
        {
          code: 'skill',
          allows: ({ steps }) => steps[0].resourceIds[0] !== 'staff1',
        },
      ],
    },
  })
  const held = await restricted.holds.create({ ...cmd, key: 'hold' })
  const saved = await restricted.holds.convert({ id: held.id, revision: held.revision, key: 'buy' })
  assert.equal(await who(saved), 'staff0')
  await api.bookings.cancel({ id: saved.id, revision: saved.revision, key: 'cancel' })
  const next = await api.bookings.create(cmd)
  assert.equal(await who(next), 'staff1')
  await api.bookings.cancel({ id: first.id, revision: first.revision, key: 'remove' })
  const fixed = input(9, 'exact', 'staff2')
  assert.equal(await who(await api.bookings.create({ key: fixed.key, plan: fixed.plan })), 'staff2')
})

test('best-fit uses daily load for a shared pool and observes gaps before upcoming bookings', async () => {
  for (const quantity of [1, 2]) {
    const seed = catalog()
    seed.resources[1].quantity = quantity
    const { api, who } = setup('best-fit', { seed, resources: query.resources })
    const { key, plan } = input(11, 'named', 'staff1')
    await api.bookings.create({ key, plan })
    assert.equal(
      await who(await api.bookings.create(input(10, 'auto'))),
      quantity === 1 ? 'staff1' : 'staff0',
    )
  }
})

test('best-fit uses elapsed time across the repeated hour in Warsaw', async () => {
  const seed = catalog()
  for (const resource of seed.resources.slice(0, 2)) {
    resource.schedules = [
      {
        scheduleType: 'manual',
        manualSlots: [{ date: '2027-10-31', startTime: '01:00', endTime: '04:00' }],
      },
    ]
  }
  const { reserve, who } = setup('best-fit', {
    seed,
    resources: query.resources,
    clock: () => Date.parse('2027-10-01T00:00Z'),
  })
  const api = reserve.forRequest({ ...request, timezone: 'Europe/Warsaw' })
  const { key, plan } = input(9, 'first', 'staff1')
  plan.steps[0].startTime = '2027-10-31T02:00:00+02:00'
  await api.bookings.create({ key, plan })
  const next = input(10, 'second')
  next.plan.steps[0].startTime = '2027-10-31T02:00:00+01:00'
  assert.equal(await who(await api.bookings.create(next)), 'staff1')
})

test('work before a skipped midnight does not affect the next local day', async () => {
  const seed = catalog(3)
  seed.services[1].duration = 30
  for (const resource of seed.resources.slice(0, 3)) {
    resource.schedules = [{
      scheduleType: 'manual',
      manualSlots: [
        { date: '2025-09-06', startTime: '23:00', endTime: '23:30' },
        { date: '2025-09-07', startTime: '09:00', endTime: '12:00' },
      ],
    }]
  }
  for (const mode of ['round-robin', 'least-loaded', 'best-fit']) {
    const { reserve, who } = setup(mode, { seed, clock: () => Date.parse('2025-09-01T00:00Z') })
    const api = reserve.forRequest({ ...request, timezone: 'America/Santiago' })
    const { key, plan } = input(9, 'prior')
    plan.steps[0].startTime = '2025-09-06T23:00:00-04:00'
    await api.bookings.create({ key, plan })
    const cmd = input(10, 'next')
    cmd.plan.steps[0].startTime = '2025-09-07T09:00:00-03:00'
    assert.equal(await who(await api.bookings.create(cmd)), 'staff0', mode)
  }
})

test('one locked snapshot serves 100 attempts and receipt replay bypasses assignment', async () => {
  const people = Array.from({ length: 100 }, (_, i) => 'staff' + i)
  for (const mode of ['round-robin', 'least-loaded', 'best-fit']) {
    const store = memoryStorage(catalog(people.length))
    const calls = []
    const attempts = []
    const { api, who } = setup(mode, {
      resources: { anyOf: people },
      storage: () => ({
        ...store,
        transaction: run => store.transaction(tx => run({
          ...tx,
          lock(ids, services) {
            calls.push(['lock', ids])
            return tx.lock(ids, services)
          },
          busy(ids, ...args) {
            calls.push(['busy', ids.toSorted()])
            return tx.busy(ids, ...args)
          },
        })),
      }),
      policies: {
        booking: [{
          code: 'qualified',
          allows({ steps }) {
            const person = steps[0].resourceIds[0]
            attempts.push(person)
            return person === people.at(-1)
          },
        }],
      },
    })
    const cmd = input(9, 'last')
    const saved = await api.bookings.create(cmd)
    assert.deepEqual(await api.bookings.create(cmd), saved)
    assert.equal(await who(saved), people.at(-1))
    assert.deepEqual(attempts, people)
    const sorted = people.toSorted()
    assert.deepEqual(calls, [['lock', sorted], ['busy', sorted]])
    assert.equal(store.inspect().events.length, 1)
  }
})

test('substitution matches named allocations even when a candidate is also required', async () => {
  for (const [preview, chosen] of [['staff0', 'staff1'], ['staff1', 'staff0'], ['staff1', 'staff2']]) {
    const seed = catalog(3)
    Object.assign(seed.services[1], {
      requiredResources: ['staff0', 'pool'], bufferTimeBefore: 10, bufferTimeAfter: 5,
    })
    seed.resources[2].role = 'specialist'
    const delegated = setup('least-loaded', {
      seed,
      policies: { booking: [{ code: 'skill', allows: ({ steps }) => steps[0].resourceIds[0] === chosen }] },
    })
    const named = setup('least-loaded', { seed })
    const command = input(11, 'delegate', preview)
    const { plan, key } = input(11, 'named', chosen)
    const a = await delegated.api.holds.create(command)
    const b = await named.api.holds.create({ plan, key })
    const actual = await delegated.store.claim(a.id)
    const expected = await named.store.claim(b.id)
    assert.deepEqual(actual.lines, expected.lines)
    assert.deepEqual(actual.plan, expected.plan)
    assert.equal(command.plan.steps[0].resourceIds[0], preview)
  }
})

test('assignment checks occupancy inside buffers and at the end of the complete plan', async () => {
  const seed = catalog(3)
  seed.services[1].bufferTimeAfter = 15
  const { reserve, api, store } = setup('least-loaded', {
    seed,
    extra: [{ key: 'followup', serviceId: 'visit', resources: { allOf: ['staff2'] } }],
  })
  const other = createReserve({ clock, storage: () => store }).forRequest({
    scope: request.scope, principal: 'other',
  })
  async function book(person, time, key) {
    const startTime = '2032-01-05T' + time + ':00Z'
    const step = { id: 'existing', serviceId: 'other', resourceIds: [person], startTime }
    return other.bookings.create({ key, plan: { steps: [step] } })
  }
  await book('staff0', '10:00', 'left')
  await book('staff1', '12:00', 'right')
  const cmd = input(11, 'visit')
  cmd.plan.steps.push({
    id: 'scan', serviceId: 'visit', resourceIds: ['staff2'], startTime: '2032-01-05T15:00Z',
  })
  const caller = reserve.forRequest({
    ...request, policies: { booking: [{ code: 'no_scan_staff', allows: ({ steps }) => steps[0].resourceIds[0] !== 'staff2' }] },
  })
  await assert.rejects(caller.bookings.create(cmd), { code: 'policy_denied' })
  const later = await book('staff2', '15:45', 'late')
  await assert.rejects(api.bookings.create(cmd), { code: 'slot_taken' })
  await other.bookings.cancel({ id: later.id, revision: later.revision, key: 'cancel' })
  const saved = await api.bookings.create(cmd)
  const { plan } = await api.bookings.get({ id: saved.id })
  assert.deepEqual(plan.steps.map(s => s.resourceIds), [['staff2'], ['staff2']])
})

test('invalid occupancy outside the appointment still fails closed during ranking', async () => {
  const store = memoryStorage(catalog(3))
  const { api } = setup('best-fit', {
    storage: () => ({
      ...store,
      transaction: run => store.transaction(tx => run({
        ...tx,
        busy: async () => [{
          resource: 'staff1', units: 0,
          blockedStart: Date.parse('2032-01-05T13:00Z'), blockedEnd: Date.parse('2032-01-05T14:00Z'),
        }],
      })),
    }),
  })
  await assert.rejects(api.bookings.create(input(9, 'invalid')), { code: 'invalid_occupancy' })
  assert.equal(store.inspect().claims.size, 0)
})
