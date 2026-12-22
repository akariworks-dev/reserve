import assert from 'node:assert/strict'
import test from 'node:test'
import { createReserve } from '@akariworks/reserve'
import { bookingWindowPolicy } from '@akariworks/reserve/extensions'
import { memoryStorage } from '@akariworks/reserve-testing'
import { catalog, clock, query, stage, visits } from './fixtures.ts'

const identity = { scope: 'clinic', principal: 'patient' }
const input = { key: 'new', plan: visits([stage]) }
const at = (h) => stage.startTime.replace('09:', h + ':')
function setup(plugins, options = {}) {
  const store = memoryStorage(catalog())
  return createReserve({ storage: () => store, clock, plugins, ...options })
}

test('booking window checks every start and includes both elapsed-time boundaries', () => {
  const limits = { minimumNoticeMinutes: 60, maximumAdvanceMinutes: 120 }
  const nowMs = Date.parse('2032-03-28T01:30:00+01:00')
  const first = '2032-03-28T03:30:00+02:00'
  const last = '2032-03-28T04:30:00+02:00'
  const policy = bookingWindowPolicy(limits)
  const allows = (...starts) => policy.allows({ nowMs, allocations: starts.map(startTime => ({
    startTime, startMs: Temporal.Instant.from(startTime).epochMilliseconds,
  })) })
  assert.equal(policy.code, 'booking_window')
  assert.equal(allows(first, last), true)
  assert.equal(allows(last, '2032-03-28T03:29:59.999+02:00'), false)
  assert.equal(allows(first, '2032-03-28T04:30:00.001+02:00'), false)
  assert.equal(policy.holdUntil(Date.parse(first)), nowMs + 1)
  assert.throws(() => bookingWindowPolicy({ ...limits, maximumAdvanceMinutes: 59 }), RangeError)
  assert.throws(() => bookingWindowPolicy({ minimumNoticeMinutes: -1 }), RangeError)
  const stale = { minimumNoticeMinute: 60 }
  assert.throws(() => bookingWindowPolicy({ ...stale }), {
    code: 'unknown_field', path: 'bookingWindowPolicy.minimumNoticeMinute',
  })
})

test('policy instants exclude buffers on implicit ends, fixed slots and required pools', async () => {
  const seed = catalog()
  Object.assign(seed.services[0], { bufferTimeBefore: 15, bufferTimeAfter: 10 })
  const store = memoryStorage(seed)
  const seen = new Set()
  const rule = {
    code: 'visit_times',
    allows({ steps: [step], allocations, timeZone, nowMs }) {
      assert.equal(nowMs, clock())
      assert.equal(timeZone, 'Europe/Warsaw')
      assert.equal(step.startMs, Date.parse(step.startTime))
      assert.equal(step.endMs, Date.parse(step.endTime))
      assert.equal(step.endMs - step.startMs, 3600000)
      assert.equal(allocations.length, 2)
      for (const line of allocations) {
        assert.equal(line.startMs, step.startMs)
        assert.equal(line.endMs, step.endMs)
        assert.equal(line.blockedStart, step.startMs - 15 * 60000)
        assert.equal(line.blockedEnd, step.endMs + 10 * 60000)
      }
      seen.add(step.startMs)
      return true
    },
  }
  const api = createReserve({ storage: () => store, clock, policies: { booking: [rule] } })
    .forRequest({ ...identity, timezone: 'Europe/Warsaw' })
  await api.availability.search({ ...query, projection: 'summary' })
  assert.ok(seen.size > 1)
  seen.clear()
  await api.bookings.create(input)
  assert.deepEqual([...seen], [Date.parse(stage.startTime)])
})

test('decision clocks stay within the Temporal instant range', async () => {
  for (const now of [-8640000000000001, 8640000000000001]) {
    const api = setup([], { clock: () => now }).forRequest(identity)
    await assert.rejects(api.availability.evaluate({ plan: input.plan }), { code: 'invalid_clock' })
  }
})

test('replacement offers, evaluations, previews and locked moves share the named rule', async () => {
  const seen = []
  const actions = ['reschedule']
  const reserve = setup(
    [
      {
        name: 'clinic',
        policies: {
          transition: [
            {
              code: 'isolation',
              actions,
              allows: ({ claim, proposed }) => {
                claim.lines[0].startMs = -1
                proposed.lines[0].endMs = -1
                proposed.lines.length = 0
                return true
              },
            },
            {
              code: 'late_only',
              actions,
              allows: ({ claim, proposed, nowMs, timeZone }) => {
                assert.equal(timeZone, 'Europe/Warsaw')
                assert.equal(nowMs, clock())
                assert.equal(claim.lines[0].startMs, Date.parse(stage.startTime))
                assert.equal(claim.plan.steps[0].endTime, undefined)
                assert.equal('startMs' in claim.plan.steps[0], false)
                for (const line of [...claim.lines, ...proposed.lines]) {
                  assert.equal(line.startMs, Date.parse(line.startTime))
                  assert.equal(line.endMs, Date.parse(line.endTime))
                }
                return Temporal.Instant.fromEpochMilliseconds(proposed.lines[0].startMs)
                  .toZonedDateTimeISO(timeZone).hour >= 12
              },
            },
          ],
        },
      },
    ],
    { observe: (e) => seen.push(e) },
  )
  actions.length = 0
  const { bookings, availability } = reserve.forRequest({ ...identity, timezone: 'Europe/Warsaw' })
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
    { name: 'clinic-limit', constraints: { maxActivePerOwner: 1 } },
    { name: 'cancel', constraints: { cancellationNoticeMinutes: 120 } },
    { name: 'move', constraints: { rescheduleNoticeMinutes: 120 } },
    { name: 'other', constraints: { maxActivePerOwner: 4, cancellationNoticeMinutes: 15 } },
  ]
  for (const order of [plugins, [...plugins].reverse()]) {
    const { bookings, holds } = setup(order, {
      clock: () => Date.parse(stage.startTime) - 3600000,
      constraints: { maxActivePerOwner: 2, rescheduleNoticeMinutes: 30 },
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
    { name: 'calendar', constraints: { requiredCalendars: [{ code: 'crm', maxAgeMs: 100 }] } },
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
  const reserve = setup([{ name: 'clinic', policies: { transition: [rule] } }])
  assert.throws(() => reserve.forRequest({ ...identity, policies: { booking: [rule] } }), /unique/)
  reserve.forRequest(identity)
  assert.throws(() => setup([{ name: 'a', policies: {
    booking: [rule],
    transition: [rule],
  } }]), {
    code: 'invalid_transition_policy',
  })
  assert.throws(
    () => setup([{ name: 'a', policies: { transition: [{ ...rule, actions: ['create'] }] } }]),
    { code: 'invalid_transition_action' },
  )
  assert.throws(() => setup([{ name: 'calendar', constraints: { requiredCalendars: [{ code: 'crm', maxAgeMs: -1 }] } }]), {
    code: 'invalid_calendar_requirement',
  })
  assert.throws(() => setup([{ name: 'a', constraints: { allowOffGrid: true } }]))
})

test('async transition callbacks fail closed with host diagnostics', async () => {
  const seen = []
  const { bookings } = setup(
    [{ name: 'clinic', policies: { transition: [{ code: 'broken', allows: async () => true }] } }],
    { observe: (e) => seen.push(e) },
  ).forRequest(identity)
  const { id, revision } = await bookings.create(input)
  await assert.rejects(bookings.cancel({ id, revision, key: 'cancel' }))
  assert.equal(seen.at(-1).reason, 'policy_failure')
  assert.equal(seen.at(-1).policy, 'broken')
})

for (const [day, localNow, localStart] of [
  ['2032-03-28', '01:30+01:00', '03:30+02:00'],
  ['2032-10-31', '02:30+02:00', '02:30+01:00'],
]) {
  test('window and exclusive conversion across the Warsaw offset change on ' + day, async () => {
    const timezone = 'Europe/Warsaw'
    const instant = time => Temporal.ZonedDateTime.from(day + 'T' + time + '[' + timezone + ']')
    const edge = instant(localNow).epochMilliseconds
    const start = instant(localStart).epochMilliseconds
    assert.equal(start - edge, 3600000)
    const startTime = new Date(start).toISOString()
    const plan = visits([{ ...stage, startTime: day + 'T' + localStart }])
    const range = { from: day, to: Temporal.PlainDate.from(day).add({ days: 1 }).toString() }
    const resources = { allOf: ['staff0'] }
    const steps = [{ serviceId: 'visit', id: 'one', resources }]
    for (const tick of ['equal', 'late', 'during-read']) {
      let now = edge
      let advance = false
      const seed = catalog()
      seed.services[0].bufferTimeBefore = 15
      for (const shift of seed.resources[0].schedules[0].recurringSlots) {
        Object.assign(shift, { startTime: '00:00', endTime: '06:00' })
      }
      const store = memoryStorage({
        ...seed, onRead(key) { if (advance && key === 'busy') now = edge + 1 },
      })
      const { availability, holds } = createReserve({
        storage: () => store, clock: () => now,
        policies: { booking: [bookingWindowPolicy({ minimumNoticeMinutes: 60, maximumAdvanceMinutes: 120 })] },
      }).forRequest({ ...identity, timezone })
      if (tick === 'equal') {
        for (const [delta, allowed] of [[-3600001, false], [-3600000, true], [0, true], [1, false]]) {
          now = edge + delta
          const includes = rows => rows.some(row => row.startTime === startTime)
          assert.equal((await availability.evaluate({ plan })).available, allowed)
          assert.equal(includes(await availability.search({ ...query, resources, range })), allowed)
          assert.equal(includes(await availability.findPlans({ range, steps, limit: 100 })), allowed)
        }
      }
      now = edge - 60000
      const { id, revision, expiresAt } = await holds.create({ plan, key: 'hold' })
      assert.equal(expiresAt, edge + 1)
      assert.equal((await store.claim(id)).lines[0].blockedStart, start - 900000)
      now = tick === 'late' ? edge + 1 : edge
      advance = tick === 'during-read'
      const purchase = holds.convert({ id, revision, key: 'buy' })
      if (tick === 'equal') assert.equal((await purchase).status, 'pending')
      else {
        await assert.rejects(purchase, { code: 'hold_mismatch' })
        assert.equal(store.inspect().events.length, 1)
      }
    }
  })
}

test('zero notice still respects the engine start boundary for holds', async () => {
  const start = Date.parse(stage.startTime)
  for (const pendingUntil of ['start', 'end']) {
    let now = start - 1
    const { holds, availability } = setup([], {
      policies: { booking: [bookingWindowPolicy({})] },
      clock: () => now, settings: { pendingUntil },
    }).forRequest(identity)
    const { id, revision, expiresAt } = await holds.create(input)
    assert.equal(expiresAt, pendingUntil === 'start' ? start : start + 1)
    now = start
    const purchase = holds.convert({ id, revision, key: 'buy' })
    if (pendingUntil === 'end') assert.equal((await purchase).status, 'pending')
    else {
      await assert.rejects(purchase, { code: 'hold_mismatch' })
      assert.equal((await availability.evaluate({ plan: input.plan })).reason, 'past')
    }
  }
})

test('host calendar constraints combine with plugins and are copied before requests', async () => {
  for (const [host, plugin] of [[50, 100], [100, 50]]) {
    const requiredCalendars = [{ code: 'crm', maxAgeMs: host }]
    const reserve = setup([{ name: 'calendar', constraints: { requiredCalendars: [{ code: 'crm', maxAgeMs: plugin }] } }], {
      constraints: { requiredCalendars },
    })
    requiredCalendars.length = 0
    const api = age => reserve.forRequest({
      ...identity,
      providers: [{
        code: 'crm', version: '1', coverage: 'complete',
        maxAgeMs: 1000, asOf: clock() - age, intervals: [],
      }],
    })
    await assert.rejects(api(51).holds.create(input), { code: 'calendar_unavailable' })
    assert.equal((await api(50).holds.create(input)).status, 'held')
  }
})

test('selection policies reject asynchronous results and invalid configuration', async () => {
  const policy = { code: 'skills', allows: () => true }
  assert.throws(() => setup([], { policies: { booking: [{ ...policy, allowsSelection: 42 }] } }), {
    code: 'invalid_policy',
  })
  const events = []
  const api = setup([], {
    observe: event => events.push(event),
    policies: { booking: [{ ...policy, allowsSelection: async () => false }] },
  }).forRequest(identity)
  await assert.rejects(
    api.availability.findPlans({ range: query.range, steps: [{ id: 'step0', serviceId: 'other', resources: query.resources }] }),
    /Booking policy failed/,
  )
  assert.equal(events[0].reason, 'policy_failure')
  assert.equal(events[0].policy, 'skills')
})
