import assert from 'node:assert/strict'
import test from 'node:test'
import { createReserve } from '@akariworks/reserve'
import { memoryStorage } from '@akariworks/reserve-testing'
import { catalog, clock, query } from './fixtures.js'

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
    policies: [
      {
        code: 'skills',
        allowsSelection: ({ index, resourceIds }) => index !== 0 || resourceIds[0] !== 'staff0',
        allows: ({ steps }) => steps.length === 2,
      },
    ],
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
    policies: [
      {
        code: 'error',
        allows: () => {
          throw Error('offline')
        },
      },
    ],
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
