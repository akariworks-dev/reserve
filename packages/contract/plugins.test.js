import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createReserve,
  ownerQuota,
  cancellationWindow,
  rescheduleWindow,
  requireCalendar,
} from '@akariworks/reserve'
import { memoryStorage } from '@akariworks/reserve-testing'
import { catalog, clock, query, stage, visits } from './fixtures.js'

const identity = { scope: 'clinic', principal: 'patient' }
const input = { key: 'new', plan: visits([stage]) }
const at = (h) => stage.startTime.replace('09:', h + ':')
function setup(plugins, options = {}) {
  const store = memoryStorage(catalog())
  return createReserve({ storage: () => store, clock, plugins, ...options })
}

test('replacement offers, evaluations, previews and locked moves share the named rule', async () => {
  const seen = []
  const actions = ['reschedule']
  const reserve = setup(
    [
      {
        name: 'clinic',
        transitionPolicies: [
          {
            code: 'isolation',
            actions,
            allows: ({ proposed }) => {
              proposed.lines.length = 0
              return true
            },
          },
          {
            code: 'late_only',
            actions,
            allows: ({ proposed }) => proposed.lines[0].startTime >= at(11),
          },
        ],
      },
    ],
    { observe: (e) => seen.push(e) },
  )
  actions.length = 0
  const { bookings, availability } = reserve.forRequest(identity)
  const { id, revision } = await bookings.create(input)
  const excludeReservationId = id
  const move = { id, revision, startTime: at(10) }
  assert.deepEqual(
    await availability.evaluate({
      excludeReservationId,
      plan: visits([{ ...stage, startTime: at(10) }]),
    }),
    { available: false, reason: 'transition_denied' },
  )
  assert.equal(seen.at(-1).policy, 'late_only')
  const [slot] = await availability.search({ ...query, excludeReservationId, projection: 'first' })
  assert.equal(slot.startTime, at(11))
  const [offer] = await availability.findPlans({
    range: query.range,
    steps: [{ id: 'one', serviceId: 'visit', resources: { anyOf: ['staff0'] } }],
    excludeReservationId,
    limit: 1,
  })
  assert.equal(offer.startTime, at(11))
  for (const operation of [
    () => bookings.previewReschedule(move),
    () => bookings.reschedule({ ...move, key: 'denied' }),
  ]) {
    await assert.rejects(operation(), { code: 'transition_denied' })
    assert.equal(seen.at(-1).policy, 'late_only')
  }
  const allowed = { ...move, startTime: at(11), key: 'approved' }
  const result = await bookings.reschedule(allowed)
  assert.deepEqual(await bookings.reschedule(allowed), result)
})

test('the tightest owner quota and longest notices win in either order', async () => {
  const plugins = [
    ownerQuota({ maxActive: 1 }),
    cancellationWindow({ hours: 2 }),
    rescheduleWindow({ hours: 2 }),
    { name: 'other', constraints: { maxActivePerOwner: 4, cancellationNoticeMinutes: 15 } },
  ]
  for (const order of [plugins, [...plugins].reverse()]) {
    const { bookings, holds } = setup(order, {
      clock: () => Date.parse(stage.startTime) - 3600000,
      rules: { maxActivePerOwner: 2, rescheduleNoticeMinutes: 30 },
    }).forRequest(identity)
    const { id, revision } = await bookings.create(input)
    await assert.rejects(
      holds.create({ key: 'extra', plan: visits([{ ...stage, startTime: at(11) }]) }),
      { code: 'owner_limit' },
    )
    await assert.rejects(bookings.cancel({ id, revision, key: 'cancel' }), {
      code: 'notice_required',
    })
    await assert.rejects(bookings.reschedule({ id, revision, key: 'move', startTime: at(11) }), {
      code: 'notice_required',
    })
  }
})

test('required snapshots use the shortest age and still permit release during outages', async () => {
  const reserve = setup([
    requireCalendar({ code: 'crm', maxAgeMs: 100 }),
    { name: 'other', constraints: { requiredCalendars: [{ code: 'crm', maxAgeMs: 500 }] } },
  ])
  const api = (age) =>
    reserve.forRequest({
      ...identity,
      providers: [
        {
          code: 'crm',
          version: '1',
          coverage: 'complete',
          asOf: clock() - age,
          maxAgeMs: 1000,
          intervals: [],
        },
      ],
    })
  await assert.rejects(api(101).availability.search(query), { code: 'calendar_unavailable' })
  const offline = reserve.forRequest(identity)
  await assert.rejects(offline.holds.create(input), { code: 'calendar_unavailable' })
  const { id, revision } = await api(100).holds.create(input)
  await offline.holds.release({ id, revision, key: 'free' })
})

test('invalid restrictions and ambiguous policy codes fail before checkout', () => {
  const rule = { code: 'shared', allows: () => true }
  const reserve = setup([{ name: 'clinic', transitionPolicies: [rule] }])
  assert.throws(() => reserve.forRequest({ ...identity, policies: [rule] }), /unique/)
  reserve.forRequest(identity)
  assert.throws(() => setup([{ name: 'a', policies: [rule], transitionPolicies: [rule] }]), {
    code: 'invalid_transition_policy',
  })
  assert.throws(
    () => setup([{ name: 'a', transitionPolicies: [{ ...rule, actions: ['create'] }] }]),
    { code: 'invalid_transition_action' },
  )
  assert.throws(() => setup([requireCalendar({ code: 'crm', maxAgeMs: -1 })]), {
    code: 'invalid_calendar_requirement',
  })
  assert.throws(() => setup([{ name: 'a', constraints: { allowOffGrid: true } }]))
})

test('async transition callbacks fail closed with host diagnostics', async () => {
  const seen = []
  const { bookings } = setup(
    [{ name: 'clinic', transitionPolicies: [{ code: 'broken', allows: async () => true }] }],
    { observe: (e) => seen.push(e) },
  ).forRequest(identity)
  const { id, revision } = await bookings.create(input)
  await assert.rejects(bookings.cancel({ id, revision, key: 'cancel' }))
  assert.equal(seen.at(-1).reason, 'policy_failure')
  assert.equal(seen.at(-1).policy, 'broken')
})
