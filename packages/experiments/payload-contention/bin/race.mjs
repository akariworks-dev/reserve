import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { waitForLock } from './postgres-lock.ts'
import { book, documents, host, offer, prepare } from './workload.mjs'

// Only the two participants use the coordinator pool until both PIDs are known.
// Detect an early return instead of hanging if an operation never reaches a gate.
function start(pool, work) {
  const pid = once(pool, 'acquire', { signal: AbortSignal.timeout(10000) }).then(
    ([client]) => client.processID,
  )
  const result = work()
  const beforeFinish = async (gate) => {
    const value = await Promise.race([gate, result.then(() => undefined)])
    assert.notEqual(value, undefined, 'Operation finished before the lock check')
    return value
  }
  return { result, backend: beforeFinish(pid), beforeFinish }
}

async function race(payload, profile, offerFirst, conflict) {
  const pool = payload.db.pool
  const scope = randomUUID()
  const sharedRoom = conflict === 'room-buffer'
  const entries = await prepare(payload, { scope, test: 'race', staff: 2 })
  // Only the room is shared here. The second service begins exactly when
  // the first ends, five minutes before the room becomes available.
  const booking = sharedRoom ? book('buffer', 1) : book('race', 8)
  const [visit] = booking.plan.steps
  if (sharedRoom) visit.resourceIds = ['staff1', 'room-01']
  const reached = Promise.withResolvers()
  const resume = Promise.withResolvers()
  let reads = 0
  // Booking reads occupancy under the resource lock. Matching first reads
  // while searching and rechecks on the locked hold creation.
  const leader = host(payload, scope, profile, async () => {
    if (++reads !== (offerFirst ? 2 : 1)) return
    reached.resolve(true)
    await resume.promise
  })
  const follower = host(payload, scope, profile === 'main' ? 'rc5' : 'main')
  const match = (actor) => actor.waitlist.match(offer('race', 0))
  const reserve = (actor) => actor.bookings('desk-8').create(structuredClone(booking))
  const first = start(pool, () => (offerFirst ? match(leader) : reserve(leader)))
  let second
  try {
    const blocker = await first.backend
    await first.beforeFinish(reached.promise)
    second = start(pool, () => (offerFirst ? reserve(follower) : match(follower)))
    const waiter = await second.backend
    assert.notEqual(blocker, waiter)
    await waitForLock(pool, second.result, {
      blocker,
      waiter,
      operation: 'booking versus waitlist ' + conflict,
    })
  } finally {
    resume.resolve()
    await Promise.allSettled([first.result, second?.result])
  }
  const winner = await first.result
  assert(winner)
  if (offerFirst) {
    await assert.rejects(second.result, { code: 'slot_taken', status: 409 })
    assert.deepEqual(await match(follower), winner)
  } else {
    assert.equal(await second.result, null)
    assert.deepEqual(await reserve(follower), winner)
  }
  const docs = documents(payload, scope)
  const claims = await docs('claims')
  assert.equal(claims.length, 1)
  const [{ ref, body }] = claims
  assert.equal(body.status, offerFirst ? 'held' : 'pending')
  assert.equal(body.actor, offerFirst ? 'guest-0' : 'desk-8')
  const journal = await docs('waitlist')
  const states = journal.filter((row) => row.body.state)
  assert.equal(states.length, entries.length)
  for (const [i, entry] of entries.entries()) {
    const state = states.find((row) => row.entryRef === entry.entryId)
    const offered = offerFirst && i === 0
    assert.equal(state.kind, offered ? 'offered' : 'waiting')
    assert.deepEqual(state.body.state, offered ? winner : entry)
    if (offered) assert.equal(state.body.hold.id, ref)
  }
  if (!offerFirst) assert.equal(winner.id, ref)
  assert.deepEqual(
    (await docs('commands')).map((d) => d.body.receipt.id),
    [ref],
  )
  assert.deepEqual(
    (await docs('events')).map((d) => d.body.id),
    [ref],
  )
  const allocations = await docs('allocations')
  assert(allocations.every((a) => a.claimRef === ref && a.units === 1))
  const resources = offerFirst ? ['room-01', 'staff0'] : visit.resourceIds.toSorted()
  assert.deepEqual(allocations.map((a) => a.resourceRef).sort(), resources)
  const low = Date.parse(offerFirst ? offer('race', 0).window.from : visit.startTime)
  assert(allocations.every((a) => a.low === low && a.high === low + 30 * 60000))
  return {
    conflict,
    profile,
    winner: offerFirst ? 'match' : 'book',
    claims: claims.length,
    allocations: allocations.length,
  }
}

export async function checkBothOrders(payload) {
  const controls = []
  for (const conflict of ['employee', 'room-buffer']) {
    for (const profile of ['main', 'rc5']) {
      for (const offerFirst of [true, false]) {
        controls.push(await race(payload, profile, offerFirst, conflict))
      }
    }
  }
  return controls
}
