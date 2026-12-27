import { verifyWaitlistShutdown } from './waitlist-shutdown.ts'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { payloadTransport } from './payload-transport.ts'
import { createPayloadStorage } from '@akariworks/reserve-payload'
import { commitTransaction, initTransaction, killTransaction } from 'payload'
import { localRequest } from '../payload/request.js'
import { acceptVisit } from '../examples/checkout/payload-waitlist.ts'
import { createPayloadWaitlist, waitlistOwnerInTransaction, waitlistPlugin } from '@akariworks/reserve-payload/waitlist'
import { createWaitlistClient } from '@akariworks/reserve-sdk/waitlist'
import { catalog, clock, roomCatalog, stage, visits } from './fixtures.ts'
import { localBlocks, readLocalBlocks } from './command-lock.js'

const collectionPrefix = 'calendar-v2'
const reserve = { clock, settings: { holdMs: 300000, pendingMs: 120000 } }
export function configureWaitlist(layout, authorizeWaitlist = req => req.user) {
  return waitlistPlugin({ collectionPrefix, layout, reserve, authorizeWaitlist })({})
}

export async function testWaitlist(payload, layout) {
  await verifyWaitlistShutdown(options => createPayloadWaitlist(payload, { ...options, collectionPrefix, layout }))
  const scope = randomUUID()
  const { endpoints } = configureWaitlist(layout)
  const options = { scope, layout, collectionPrefix }
  assert.equal(endpoints.length, 5)
  const sent = []
  const worker = createPayloadWaitlist(payload, { ...options, reserve,
    webhook: { endpoint: 'https://test.invalid/hooks', secret: 'example-signing-key',
      fetch: async (_, { body }) => { sent.push(JSON.parse(body).event); return new Response(null, { status: 204 }) } } })
  await createPayloadStorage(payload, options).seed(catalog())
  const owner = { scope, principal: 'customer' }
  const client = (user, rollback) => createWaitlistClient(payloadTransport(payload, endpoints, user, rollback))
  const sdk = client(owner)
  const input = { key: 'join', window: { from: '2032-01-05T09:00Z', to: '2032-01-05T11:00Z',
    serviceId: 'visit', resourceIds: ['staff0'] } }
  await assert.rejects(client(null).join(input), { status: 401 })
  await assert.rejects(sdk.join({ ...input, priority: 1 }), { status: 400 })
  const rolledBack = await client(owner, true).join(input)
  await assert.rejects(sdk.get({ entryId: rolledBack.entryId }), { status: 404 })
  const joined = await sdk.join(input)
  assert.deepEqual(await sdk.join(input), joined)
  const { entryId } = joined
  await assert.rejects(client({ scope, principal: 'other' }).get({ entryId }), { status: 404 })
  // The authorization result may expose request-backed getters. Both queue
  // and storage must use the exact identity that passed the owner check.
  let scopes = 0, principals = 0
  const pinned = configureWaitlist(layout, () => ({
    owner: owner.principal,
    get principal() { return ++principals === 1 ? owner.principal : 'other' },
    get scope() { return ++scopes === 1 ? scope : 'other' },
  }))
  const singleRead = createWaitlistClient(payloadTransport(payload, pinned.endpoints, owner))
  assert.deepEqual(await singleRead.get({ entryId }), joined)
  assert.deepEqual([scopes, principals], [1, 1])
  const later = await sdk.join({ key: 'other', plan: visits([{ ...stage, startTime: '2032-01-05T14:00Z' }]) })
  const commands = async () => (await payload.count({
    collection: collectionPrefix + '-waitlist', overrideAccess: true,
    where: { scope: { equals: scope }, kind: { equals: 'command' } },
  })).totalDocs
  assert.equal(await commands(), 2)
  const first = await worker.poll({ limit: 1 })
  assert.ok(first.after)
  const second = await worker.poll({ after: first.after })
  assert.deepEqual([...first.errors, ...second.errors], [])
  assert.equal(first.offers.length + second.offers.length, 2)
  assert.equal(await commands(), 2)
  const [offer, other] = await Promise.all([sdk.get({ entryId }), sdk.get({ entryId: later.entryId })])
  assert.deepEqual([offer.entryId, other.entryId], [entryId, later.entryId])
  assert.equal(offer.status, 'offered')
  const accept = { entryId, revision: offer.revision, key: 'accept' }
  await client(owner, true).accept(accept)
  assert.equal((await sdk.get({ entryId })).status, 'offered')
  const [a,b] = await Promise.all([sdk.accept(accept), sdk.accept(accept)])
  assert.deepEqual(a, b)
  assert.equal(a.booking.status, 'pending')
  assert.equal(a.booking.expiresAt, clock() + 120000)
  await sdk.decline({ entryId: later.entryId, revision: 2, key: 'decline' })
  const result = await worker.drain()
  assert.equal(result.delivered, 4)
  assert.equal(result.skipped, 2)
  assert.deepEqual(sent.filter(e => e.entryId === entryId).map(e => e.status), ['waiting', 'accepted'])
}

export async function testHostAcceptance(payload, layout) {
  const scope = randomUUID()
  const blockedStart = Date.parse('2032-01-05T12:00Z')
  const blockedEnd = blockedStart + 3600000
  const collection = localBlocks.slug
  const block = (resource, req) => payload.create({ collection, req, overrideAccess: true,
    data: { scope, interval: { resource, blockedStart, blockedEnd, units: 1 } } })
  const unblock = ({ id }) => payload.delete({ collection, id, overrideAccess: true })
  const roomA = await block('room-a')
  const roomB = await block('room-b')
  let lastRequest
  async function readLocalOccupancy(input) {
    const { resourceIds, now, req } = input
    assert.equal(input.scope, scope)
    assert.equal(now, clock())
    assert.ok(resourceIds.includes(stage.resource))
    assert.ok(resourceIds.includes('pool'))
    assert.ok(payload.db.sessions[await req.transactionID])
    lastRequest = req
    return readLocalBlocks(payload, input)
  }
  const options = { scope, layout, collectionPrefix, reserve, readLocalOccupancy,
    context: (owner, operation) => ({
      principal: operation === 'match' ? 'matcher' : 'operator', grants: { actForOwner: true },
    }) }
  const trusted = { ...options, owner: 'customer' }
  await createPayloadStorage(payload, { scope, layout, collectionPrefix }).seed(roomCatalog())
  const worker = createPayloadWaitlist(payload, options)
  const customer = worker.forOwner(trusted.owner)
  const window = { serviceId: 'visit', resourceSets: [[stage.resource, 'room-a'], [stage.resource, 'room-b']],
    from: '2032-01-05T05:00Z', to: '2032-01-05T06:00Z',
    additionalRanges: [{ from: '2032-01-05T12:00Z', to: '2032-01-05T13:00Z' }] }
  const { entryId } = await customer.join({ window, key: 'join' })
  const unavailable = await worker.poll({ diagnostics: true })
  assert.deepEqual(unavailable.diagnostics.map(row => row.outcome), ['no_start'])
  assert.deepEqual(unavailable.offers, [])
  await unblock(roomB)
  const page = await worker.poll({ diagnostics: true })
  assert.equal(page.diagnostics[0].headAgeMs, 0)
  assert.equal(page.diagnostics[0].outcome, 'offered')
  assert.equal(page.offers.length, 1)
  const [offer] = page.offers
  assert.equal(offer.plan.steps[0].startTime, '2032-01-05T12:00:00.000Z')
  assert.deepEqual(offer.plan.steps[0].resourceIds, ['room-b', stage.resource])
  const command = { entryId, revision: offer.revision, key: 'accept' }
  const links = async req => (await payload.count({
    collection: 'visit-links', req, overrideAccess: true,
    where: { entryRef: { equals: JSON.stringify([scope, entryId]) } },
  })).totalDocs

  const req = await localRequest(payload)
  const lost = { code: 'transaction_lost', status: 503 }
  assert.throws(() => waitlistOwnerInTransaction(req, trusted), lost)
  async function transaction(work) {
    assert(await initTransaction(req))
    try {
      const result = await work()
      await commitTransaction(req)
      return result
    } catch (error) {
      await killTransaction(req)
      throw error
    }
  }

  for (const other of [{ owner: 'other' }, { scope: randomUUID() }]) {
    await assert.rejects(transaction(() =>
      waitlistOwnerInTransaction(req, { ...trusted, ...other }).accept(command)), { code: 'not_found' })
  }
  // Simulate a legacy writer that bypassed the resource lock. Neither
  // acceptance path may silently substitute the newly available room.
  await unblock(roomA)
  const conflictBlock = await block('room-b')
  const { endpoints } = waitlistPlugin({ collectionPrefix, layout, reserve, readLocalOccupancy,
    authorizeWaitlist: () => ({ scope, principal: trusted.owner }) })({})
  const sdk = createWaitlistClient(payloadTransport(payload, endpoints, null))
  const conflict = { code: 'slot_taken', status: 409 }
  await assert.rejects(sdk.accept(command), conflict)
  await unblock(conflictBlock)
  // Only the borrowed request can see this uncommitted block. Rejecting
  // the conversion must also roll back the host's document.
  await assert.rejects(transaction(async () => {
    await block('room-b', req)
    return acceptVisit(req, trusted, command)
  }), conflict)
  assert.equal(lastRequest, req)
  assert.equal((await payload.count({ collection, overrideAccess: true,
    where: { scope: { equals: scope } } })).totalDocs, 0)
  assert.deepEqual(await customer.get(entryId), offer)
  assert.equal(await links(), 0)
  let stale
  const failure = Error('host rejected visit')
  await assert.rejects(transaction(async () => {
    stale = waitlistOwnerInTransaction(req, trusted)
    assert.deepEqual(Object.keys(stale).sort(), ['accept', 'get'])
    assert.deepEqual(await stale.get(entryId), offer)
    const result = await acceptVisit(req, trusted, command)
    assert.equal(result.accepted.booking.status, 'pending')
    assert.equal((await stale.get(entryId)).status, 'accepted')
    assert.equal(await links(req), 1)
    throw failure
  }), failure)
  assert.equal(await links(), 0)
  assert.deepEqual(await customer.get(entryId), offer)
  await assert.rejects(transaction(() => stale.accept(command)), lost)

  const save = () => transaction(() => acceptVisit(req, trusted, command))
  const result = await save()
  assert.deepEqual(result.accepted.plan, offer.plan)
  assert.deepEqual(await customer.get(entryId), result.accepted)
  assert.deepEqual(await save(), result)
  assert.equal(await links(), 1)
  const claim = await createPayloadStorage(payload, options).claim(result.accepted.booking.id)
  assert.equal(claim.actor, trusted.owner)
  const { docs } = await payload.find({ collection: collectionPrefix + '-events', depth: 0,
    overrideAccess: true, where: { scope: { equals: scope } } })
  assert.deepEqual(docs.map(({ body }) => [body.action, body.principal]).sort(), [
    ['convert', 'operator'], ['hold', 'matcher'],
  ])
}
