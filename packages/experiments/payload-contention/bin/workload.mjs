import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { createReserve } from '@akariworks/reserve'
import * as published from '@akariworks/reserve-payload'
import { createPayloadWaitlist as oldWaitlist } from '@akariworks/reserve-payload/waitlist'
import * as candidate from '../updated/index.js'
import { createPayloadWaitlist as newWaitlist } from '../updated/waitlist.js'
import { matchDispatcher } from './dispatch.ts'
import { catalog, clock, stage } from './fixtures.ts'
import { measure, now, trace } from './measure.mjs'
import { workers, clients, expected as byCase } from './plan.mjs'

export const config = { clock, settings: { holdMs: 300000, slotStepMinutes: 5 } }
export const layout = { layout: 'indexed', collectionPrefix: 'pilot' }
export const blocks = {
  slug: 'test-blocks',
  fields: [
    ...['scope', 'resource'].map((name) => ({ name, type: 'text', required: true, index: true })),
    ...['low', 'high'].map((name) => ({ name, type: 'number', required: true })),
  ],
}
const offset = (test, i) => {
  if (test === 'buffer') return Math.floor(i / 2) * 60 + (i % 2) * 25
  return test === 'spread' || test === 'day' ? i * 30 : 0
}
const start = (minutes) => new Date(Date.parse(stage.startTime) + minutes * 60000).toISOString()
const room = (i) => 'room-' + String(i).padStart(2, '0')
const blocked = room(0)
const withDesk = (test) => ['hot', 'spread', 'desk'].includes(test)
const waitCount = (test) =>
  test === 'race' ? clients / 2 : withDesk(test) && test !== 'desk' ? clients : 0
const allStaff = (test) =>
  ['room', 'parallel'].includes(test) ? clients : withDesk(test) ? workers + 1 : 1
const slot = (test, i) => {
  const who =
    withDesk(test) && i >= clients ? i - clients + 1 : ['room', 'parallel'].includes(test) ? i : 0
  return {
    staff: 'staff' + who,
    room: room(['room', 'retry'].includes(test) ? 1 : i + 1),
    from: offset(test, i >= clients ? 0 : i),
  }
}
export function offer(test, i) {
  const s = slot(test, i)
  return {
    key: 'match-' + i,
    window: {
      from: start(s.from),
      to: start(s.from + 1),
      serviceId: 'other',
      resourceSets: [
        [s.staff, blocked],
        [s.staff, s.room],
      ],
    },
  }
}
export function book(test, i) {
  const s = slot(test, i)
  return {
    key: 'book',
    plan: {
      steps: [
        {
          id: 'visit',
          startTime: start(s.from),
          serviceId: 'other',
          resourceIds: [s.staff, s.room],
        },
      ],
    },
  }
}
const actor = (test, i) =>
  i < waitCount(test) ? 'guest-' + i : 'desk-' + (test === 'retry' ? 0 : i)

export function host(payload, scope, profile, onRead) {
  const baseline = profile === 'rc5'
  const readLocalOccupancy = async ({ scope, req, resourceIds, from, to }) => {
    assert(req && payload.db.sessions[await req.transactionID])
    const { docs } = await payload.find({
      collection: blocks.slug,
      req,
      depth: 0,
      overrideAccess: true,
      pagination: false,
      limit: 0,
      where: {
        scope: { equals: scope },
        resource: { in: resourceIds },
        low: { less_than: to },
        high: { greater_than: from },
      },
    })
    const row = trace.getStore()
    if (row) {
      row.reads++
      row.blocks += docs.length
    }
    if (onRead) await onRead()
    return docs.map((doc) => ({
      resource: doc.resource,
      blockedStart: doc.low,
      blockedEnd: doc.high,
      units: 1,
    }))
  }
  const opts = { scope, ...layout, readLocalOccupancy }
  const storage = (baseline ? published : candidate).createPayloadStorage(payload, opts)
  const waitlist = (baseline ? oldWaitlist : newWaitlist)(payload, { ...opts, reserve: config })
  const api = createReserve({ ...config, storage: () => storage })
  return {
    storage,
    waitlist,
    bookings: (principal) => api.forRequest({ scope, principal }).bookings,
  }
}

// Use identical tables and schema defaults for the two adapters. Setup and
// validation only run on the coordinator's separate pool.
export async function prepare(payload, { scope, test, staff = allStaff(test) }) {
  const { storage, waitlist } = host(payload, scope, 'rc5')
  const fixture = catalog(staff)
  const service = fixture.services.find((s) => s.id === 'other')
  Object.assign(service, { duration: 25, bufferTimeAfter: 5 })
  const rooms = new Set([blocked])
  for (let i = 0; i < clients + (withDesk(test) ? workers : 0); i++) rooms.add(slot(test, i).room)
  for (const id of rooms)
    fixture.resources.push({
      id,
      quantity: 1,
      capacityMode: 'per-reservation',
      scheduleMode: 'capacity-only',
      schedules: [],
    })
  await storage.seed(fixture)
  const entries = []
  if (waitCount(test)) {
    await payload.create({
      collection: blocks.slug,
      overrideAccess: true,
      data: { scope, resource: blocked, low: Date.parse(start(0)), high: Date.parse(start(480)) },
    })
    for (let i = 0; i < waitCount(test); i++) {
      entries.push(await waitlist.forOwner(actor(test, i)).join({ ...offer(test, i), key: 'join' }))
    }
  }
  return entries
}

export async function execute(payload, { seq, worker, profile, scope, test, mode, started }) {
  const { bookings, waitlist } = host(payload, scope, profile)
  const rows = [],
    pending = []
  const arrival = now()
  async function attempt(kind, i, work, submitted = arrival) {
    const row = { id: seq + '-' + i, worker, i, kind }
    const value = await measure(
      row,
      async () => {
        try {
          return await work()
        } catch (err) {
          if (kind === 'book' && err.code === 'slot_taken' && err.status === 409) {
            row.outcome = 'conflict'
            return null
          }
          throw err
        }
      },
      started,
      submitted,
    )
    row.value = value
    // A slot lost between the match search and the locked write rolls back.
    // Waitlist returns null for both this race and a clean no-start commit.
    row.outcome ??= value ? 'ok' : row.calls.rollback ? 'lost' : 'empty'
    rows.push(row)
    return value
  }
  const matcher = {
    match: (cmd) =>
      attempt('match', Number(cmd.key.slice('match-'.length)), () => waitlist.match(cmd)),
  }
  const serial = matchDispatcher(scope, matcher, { concurrency: 1, maxOutstanding: clients })
  const ordinary = (i, kind, submitted) =>
    attempt(kind, i, () => bookings(actor(test, i)).create(book(test, i)), submitted)
  if (test !== 'desk') {
    // Interleave race participants so each side can use one connection per worker.
    for (const group of [0, 2, 1, 3]) {
      for (let j = 0; j < workers; j++) {
        const i = group * workers + j
        if ((mode === 'scope' ? 0 : j) !== worker) continue
        if (i < waitCount(test)) {
          const cmd = offer(test, i)
          pending.push(mode === 'direct' ? matcher.match(cmd) : serial(cmd))
        } else pending.push(ordinary(i, 'book'))
      }
    }
  }
  if (withDesk(test)) {
    await setImmediate()
    pending.push(ordinary(clients + worker, 'desk', now()))
  }
  await Promise.all(pending)
  return rows
}

export function documents(payload, scope) {
  return async (suffix) =>
    (
      await payload.find({
        collection: 'pilot-' + suffix,
        overrideAccess: true,
        where: { scope: { equals: scope } },
        depth: 0,
        limit: 0,
        pagination: false,
      })
    ).docs
}

export async function verify(payload, { scope, profile, test }, entries, rows) {
  const list = documents(payload, scope)
  const [claims, allocations, journal, receipts, events] = await Promise.all(
    ['claims', 'allocations', 'waitlist', 'commands', 'events'].map(list),
  )
  const desk = rows.filter((r) => r.kind === 'desk')
  const matches = rows.filter((r) => r.kind === 'match')
  const offers = matches.filter((r) => r.value)
  const booked = rows.filter((r) => r.kind !== 'match' && r.value)
  const ok = [...booked, ...offers]
  const distinct = test === 'retry' ? ok.slice(0, 1) : ok
  const expected = byCase[test]
  assert.equal(desk.length, withDesk(test) ? workers : 0)
  assert.equal(matches.length, waitCount(test))
  assert.equal(rows.length, (test === 'desk' ? 0 : clients) + desk.length)
  assert.equal(new Set(rows.map((r) => r.i)).size, rows.length)
  assert.equal(distinct.length, expected)
  assert.equal(ok.length, test === 'retry' ? clients : expected)
  assert(desk.every((r) => r.outcome === 'ok'))
  for (const row of rows) {
    const lost = row.outcome === 'lost'
    if (lost) assert(test === 'race' && row.kind === 'match' && row.calls.resource === 1)
    assert.equal(row.calls.rollback ?? 0, row.outcome === 'conflict' || lost ? 1 : 0)
    if (row.kind === 'match') {
      assert.equal(row.calls.journal, 1)
      assert(row.blocks >= 1 && row.reads === (row.value || lost ? 2 : 1))
    } else {
      assert(!row.calls.journal)
      assert(row.outcome === 'ok' || row.outcome === 'conflict')
      if (test !== 'retry') assert.equal(row.reads, 1)
    }
  }
  if (test === 'retry') {
    for (const r of ok) assert.deepEqual(r.value, ok[0].value)
    assert.equal(
      ok.reduce((n, r) => n + r.reads, 0),
      1,
    )
  }
  assert.equal(claims.length, expected)
  assert.equal(allocations.length, expected * 2)
  const refs = claims.map((claim) => claim.ref).sort()
  assert.equal(new Set(refs).size, expected)
  assert.deepEqual(receipts.map((doc) => doc.body.receipt.id).sort(), refs)
  assert.deepEqual(events.map((doc) => doc.body.id).sort(), refs)
  const states = journal.filter((d) => d.body.state)
  assert.equal(states.length, entries.length)
  for (const type of ['command', 'event'])
    assert.equal(
      journal.filter((d) => (type === 'event' ? d.body.event : d.kind === type)).length,
      entries.length + offers.length,
    )
  for (const { i, value } of matches) {
    const stored = states.find((d) => d.entryRef === entries[i].entryId)
    assert.equal(stored.kind, value ? 'offered' : 'waiting')
    assert.deepEqual(stored.body.state, value ?? entries[i])
    assert.equal(stored.body.owner, actor(test, i))
  }
  for (const { i, kind, value } of distinct) {
    const s = slot(test, i)
    const claim = claims.find((c) => c.body.actor === actor(test, i))
    assert(claim)
    assert.equal(claim.body.status, kind === 'match' ? 'held' : 'pending')
    if (kind === 'match')
      assert.equal(states.find((d) => d.entryRef === value.entryId).body.hold.id, claim.ref)
    else assert.equal(claim.ref, value.id)
    const [step] = claim.body.plan.steps
    assert.deepEqual(step.resourceIds, [s.staff, s.room].sort())
    assert.equal(step.startTime, start(s.from))
    const parts = allocations.filter((a) => a.claimRef === claim.ref)
    assert.deepEqual(parts.map((a) => a.resourceRef).sort(), [s.staff, s.room].sort())
    for (const a of parts) {
      assert.equal(a.low, Date.parse(start(s.from)))
      assert.equal(a.high, Date.parse(start(s.from + 30)))
      assert.equal(a.units, 1)
      assert(
        allocations.every(
          (b) =>
            b.id === a.id || b.resourceRef !== a.resourceRef || a.high <= b.low || b.high <= a.low,
        ),
      )
    }
  }
  // Confirm the other adapter can replay a successful command without another effect.
  const ref = host(payload, scope, profile === 'rc5' ? 'main' : 'rc5')
  for (const first of [booked[0], offers[0]]) {
    if (!first) continue
    const replay =
      first.kind === 'match'
        ? await ref.waitlist.match(offer(test, first.i))
        : await ref.bookings(actor(test, first.i)).create(book(test, first.i))
    assert.deepEqual(replay, first.value)
  }
  const byID = (a, b) => a.id - b.id
  for (const [suffix, expectedDocs] of [
    ['events', events],
    ['waitlist', journal],
    ['commands', receipts],
    ['allocations', allocations],
    ['claims', claims],
  ]) {
    assert.deepEqual((await list(suffix)).sort(byID), expectedDocs.sort(byID))
  }
  for (const row of rows) delete row.value
  return {
    claims: claims.length,
    allocations: allocations.length,
    offers: offers.length,
    entries: entries.length,
  }
}
