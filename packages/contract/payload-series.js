import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { initTransaction, killTransaction, commitTransaction, ValidationError } from 'payload'
import { readLocalBlocks, localBlocks } from './command-lock.js'
import { localRequest } from '../payload/request.js'
import { payloadTransport } from './payload-transport.ts'
import { createPayloadStorage, reservationPlugin } from '@akariworks/reserve-payload'
import { reservationSeriesPlugin, seriesCollection, seriesInTransaction } from '@akariworks/reserve-payload/series'
import { createSeriesClient } from '@akariworks/reserve-sdk/series'
import { createReserveClient } from '@akariworks/reserve-sdk'
import { catalog, stage, visits } from './fixtures.ts'

const collectionPrefix = 'calendar-v2'
const authorize = req => req.user
const definition = { id: 'consultation', version: 1 }
export function configureSeries(layout, team = false) {
  return reservationSeriesPlugin({ collectionPrefix, layout, authorize, authorizeSeries: authorize,
    settings: { pendingUntil: 'start' }, outbox: ['calendar'],
    definitions: team ? [{ ...definition, steps: [{ key: 'doctor', serviceId: 'other', assignment: 'least-loaded',
      resources: { anyOf: ['staff0', 'staff1'] } }] }] : undefined, })({})
}

export async function testHostSeries(payload, layout) {
  const scope = randomUUID()
  const settings = { pendingUntil: 'start' }
  const context = { scope, principal: 'customer' }
  const store = createPayloadStorage(payload, { scope, collectionPrefix, layout })
  await store.seed(catalog())
  const rule = { first: '2032-01-05', time: '09:00', timeZone: 'UTC', frequency: 'daily', count: 3 }
  const command = { rule, plan: visits([stage]), key: 'buy' }
  const req = await localRequest(payload)
  const options = { collectionPrefix, layout, settings, outbox: ['calendar'],
    readLocalOccupancy(input) {
      assert.equal(input.req, req)
      assert.equal(input.scope, scope)
      return readLocalBlocks(payload, input)
    },
  }
  const bind = (identity = context) => seriesInTransaction(req, { ...options, context: identity })
  const lost = { code: 'transaction_lost', status: 503 }
  assert.throws(() => bind(), lost)
  assert.equal(seriesCollection().slug, 'reserve-series')
  const collection = seriesCollection({ collectionPrefix })
  assert.equal(collection.slug, collectionPrefix + '-series')
  assert.equal(collection.admin.hidden, true)
  for (const action of ['read', 'create', 'update', 'delete']) assert.equal(collection.access[action](), false)
  const transaction = async work => {
    assert.ok(await initTransaction(req))
    try {
      const result = await work()
      await commitTransaction(req)
      return result
    } catch (error) {
      if (req.transactionID != null) await killTransaction(req)
      throw error
    }
  }
  const count = async (collection, where = { scope: { equals: scope } }) =>
    (await payload.count({ collection, overrideAccess: true, where })).totalDocs
  const counts = async () => Promise.all(['series', 'claims', 'allocations', 'commands', 'events', 'deliveries']
    .map(name => count(collectionPrefix + '-' + name)))
  const empty = [0, 0, 0, 0, 0, 0]
  await assert.rejects(transaction(() => bind({ ...context, owner: 'other' }).create(command)), { code: 'forbidden' })
  await assert.rejects(transaction(() => bind({ ...context, grants: { actForOwner: true } }).create(command)),
    { code: 'unknown_field', path: 'grants' })
  await assert.rejects(transaction(() => bind().create({ ...command, principal: 'other' })), { code: 'unknown_field' })
  await assert.rejects(transaction(() => seriesInTransaction(req, {
    ...options, context, constraints: { maxActivePerOwner: 2 },
  }).create(command)), { code: 'owner_limit', occurrence: 2 })
  let stale
  const blockedStart = Date.parse('2032-01-07T09:00Z')
  await assert.rejects(transaction(async () => {
    stale = bind()
    assert.deepEqual(Object.keys(stale).sort(), ['create', 'get'])
    await createPayloadStorage(payload, { ...options, scope, req }).transaction(tx => tx.lock(['pool'], []))
    await payload.create({ collection: localBlocks.slug, req, overrideAccess: true, data: { scope, interval: {
      resource: 'pool', units: 1, blockedStart, blockedEnd: blockedStart + 3600000,
    } } })
    return stale.create(command)
  }), { code: 'slot_taken', occurrence: 2 })
  await assert.rejects(transaction(() => stale.create(command)), lost)
  assert.deepEqual(await counts(), empty)
  assert.equal(await count(localBlocks.slug), 0)
  const links = 'visit-links'
  const references = [0, 1, 2].map(index => JSON.stringify([scope, command.key, index]))
  const linkCount = () => count(links, { entryRef: { in: references } })
  let written = 0
  const checkout = fail => transaction(async () => {
    const series = bind()
    const result = await series.create(command)
    const view = await series.get({ seriesId: result.seriesId })
    assert.deepEqual(view.occurrences.map(row => row.booking.id),
      result.occurrences.map(row => row.receipt.id))
    for (const { index, receipt } of result.occurrences) {
      const entryRef = references[index]
      const bookingRef = JSON.stringify([scope, receipt.id])
      const local = { collection: links, req, overrideAccess: true }
      const { docs } = await payload.find({ ...local, where: { entryRef: { equals: entryRef } } })
      if (docs[0]) assert.equal(docs[0].bookingRef, bookingRef)
      else {
        await payload.create({ ...local, data: { bookingRef, entryRef: fail && index === 2 ? null : entryRef } })
        written++
      }
    }
    return result
  })
  await assert.rejects(checkout(true), ValidationError)
  assert.equal(written, 2)
  assert.equal(await linkCount(), 0)
  assert.deepEqual(await counts(), empty)
  const result = await checkout(false)
  assert.deepEqual(await checkout(false), result)
  const ref = { seriesId: result.seriesId }
  await assert.rejects(transaction(() => bind({ ...context, principal: 'other' }).get(ref)), { code: 'not_found' })
  await assert.rejects(transaction(() => bind().create({ ...command, rule: { ...rule, count: 2 } })),
    { code: 'key_reused' })
  await transaction(async () => {
    stale = bind()
    assert.equal((await stale.get(ref)).occurrences.length, 3)
  })
  await assert.rejects(stale.get(ref), lost)
  // The HTTP entry point must share the same journal and owner.
  const { endpoints } = configureSeries(layout)
  const sdk = createSeriesClient(payloadTransport(payload, endpoints, context))
  assert.deepEqual(await sdk.create(command), result)
  assert.equal(await linkCount(), 3)
  assert.deepEqual(await counts(), [1, 3, layout === 'indexed' ? 6 : 0, 3, 3, 3])
}

export async function testSeries(payload, layout, t) {
  assert.equal(reservationPlugin({ authorize })({}).endpoints.length, 13)
  const { endpoints } = configureSeries(layout)
  assert.equal(endpoints.length, 21)
  const scope = randomUUID()
  const owner = { scope, principal: 'customer' }
  const store = createPayloadStorage(payload, { scope, layout, collectionPrefix })
  await store.seed(catalog())
  const transport = (user, rollback) => payloadTransport(payload, endpoints, user, rollback)
  const preview = endpoints.find(e => e.path === '/reserve/series/preview')
  const malformed = type => preview.handler(new Request('https://clinic.test/api' + preview.path,
    { method: 'POST', headers: { 'Content-Type': type }, body: '{' }))
  assert.equal((await malformed('text/plain')).status, 415)
  assert.equal((await malformed('application/json; charset=utf-8')).status, 400)
  const sdk = createSeriesClient(transport(owner))
  const single = createReserveClient(transport(owner))
  const rule = { first: '2032-01-05', time: '09:00', timeZone: 'UTC', frequency: 'daily', count: 3 }
  const input = { rule, plan: visits([stage]) }
  // The host may reuse or change its own data after registration.
  const constraints = { maxActivePerOwner: 2 }
  const plugins = [{ name: 'clinic', constraints: { maxActivePerOwner: 1 } }]
  const routes = reservationSeriesPlugin({
    collectionPrefix, layout, authorize, authorizeSeries: authorize, constraints, plugins,
  })({}).endpoints
  constraints.maxActivePerOwner = 5
  plugins[0].constraints.maxActivePerOwner = 4
  plugins.length = 0
  const isolated = { ...owner, scope: randomUUID() }
  await createPayloadStorage(payload, { scope: isolated.scope, layout, collectionPrefix }).seed(catalog())
  const restrictedTransport = payloadTransport(payload, routes, isolated)
  const limited = createSeriesClient(restrictedTransport)
  assert.equal((await limited.preview(input)).occurrences[1].reason, 'owner_limit')
  await assert.rejects(limited.create({ ...input, key: 'quota' }), { code: 'owner_limit', occurrence: 1 })
  const limitedSingle = createReserveClient(restrictedTransport)
  const first = await limitedSingle.bookings.create({ key: 'one', plan: input.plan })
  await assert.rejects(limitedSingle.bookings.create({
    key: 'two', plan: visits([{ ...stage, startTime: '2032-01-05T12:00Z' }]),
  }), { code: 'owner_limit' })
  await limitedSingle.bookings.cancel({ key: 'clear', id: first.id, revision: first.revision })
  const command = { ...input, key: 'buy' }
  const counts = () => Promise.all(['series','claims','allocations','commands','events','deliveries'].map(async name =>
    (await payload.count({ collection: collectionPrefix + '-' + name, overrideAccess: true,
      where: { scope: { equals: scope } } })).totalDocs))
  const blockedStart = Date.parse('2032-01-07T09:00Z')
  const localRoutes = reservationSeriesPlugin({
    collectionPrefix, layout, authorize, authorizeSeries: authorize,
    async readLocalOccupancy({ from, to }) {
      return from <= blockedStart && blockedStart < to
        ? [{ resource: 'pool', blockedStart, blockedEnd: blockedStart + 3600000, units: 1 }] : []
    },
  })({}).endpoints
  const local = payloadTransport(payload, localRoutes, owner)
  const series = createSeriesClient(local)
  assert.equal((await series.preview(input)).occurrences[2].reason, 'slot_taken')
  await assert.rejects(series.create(command), { code: 'slot_taken', occurrence: 2 })
  await assert.rejects(createReserveClient(local).bookings.create({
    key: 'local', plan: visits([{ ...stage, startTime: new Date(blockedStart).toISOString() }]),
  }), { code: 'slot_taken' })
  assert.deepEqual(await counts(), [0,0,0,0,0,0])
  const delegate = createSeriesClient(transport({ ...owner, owner: 'other', grants: { actForOwner: true } }))
  await assert.rejects(delegate.create(command), { status: 403 })
  await assert.rejects(sdk.create({ ...command, principal: 'other' }), { code: 'unknown_field' })
  await assert.rejects(createSeriesClient(transport(null)).preview(input), { status: 403 })
  await assert.rejects(sdk.preview({ ...input, rule: { ...rule, count: 101 } }), { code: 'invalid_rule' })
  // Both previews must reuse the catalog within their own read transaction.
  async function previewWithCatalog(run) {
    // Keep catalog reads observable on the Local API for this hook scenario.
    const originals = ['services', 'resources'].map(kind => {
      const hooks = payload.collections[collectionPrefix + '-' + kind].config.hooks
      const original = hooks.afterRead
      hooks.afterRead = [({ doc }) => doc]
      return () => { hooks.afterRead = original }
    })
    const find = t.mock.method(payload, 'find')
    try {
      const result = await run()
      for (const kind of ['services', 'resources']) {
        const name = collectionPrefix + '-' + kind
        assert.equal(find.mock.calls.filter(call => call.arguments[0].collection === name).length, 1, name)
      }
      return result
    } finally {
      find.mock.restore()
      for (const restore of originals) restore()
    }
  }
  assert.equal((await previewWithCatalog(() => sdk.preview(input))).available, true)
  const restricted = createSeriesClient(transport({
    ...owner, policies: { booking: [{ code: 'closed', allows: () => false }] },
  }))
  const denied = await restricted.preview(input)
  assert.deepEqual(denied.occurrences.map(row => row.reason), Array(3).fill('policy_denied'))
  const gap = { rule: { ...rule, first: '2032-03-26', time: '02:30',
    timeZone: 'Europe/Warsaw', exclude: ['2032-03-27'] }, plan: input.plan }
  for (const call of [() => sdk.preview(gap), () => sdk.create({ ...gap, key: 'gap' })]) {
    await assert.rejects(call, { status: 400, code: 'invalid_rule', occurrence: 2 })
  }
  const checkout = createSeriesClient(transport(owner, true))
  await checkout.create(command)
  assert.deepEqual(await counts(), [0,0,0,0,0,0])
  const blocker = await single.bookings.create({ key: 'single',
    plan: visits([{ ...stage, startTime: '2032-01-07T09:00Z' }]) })
  const before = await counts()
  // The host must receive a thrown error even after earlier visits have been
  // written. Returning an HTTP response here could allow a partial commit.
  await assert.rejects(checkout.create(command), { code: 'slot_taken', occurrence: 2 })
  assert.deepEqual(await counts(), before)
  await assert.rejects(sdk.create(command), { code: 'slot_taken', occurrence: 2 })
  assert.deepEqual(await counts(), before)
  await single.bookings.cancel({ id: blocker.id, revision: blocker.revision, key: 'free' })
  const [created, replay] = await Promise.all([sdk.create(command), sdk.create(command)])
  assert.deepEqual(created, replay)
  await assert.rejects(sdk.create({ ...command, rule: { ...rule, count: 2 } }), { code: 'key_reused' })
  const { seriesId } = created
  await t.test('series views batch standard claims in journal order and honor live read hooks', async t => {
    const req = await localRequest(payload)
    await initTransaction(req)
    const joined = createPayloadStorage(payload, { scope, layout, collectionPrefix, req })
    const key = (collectionPrefix + '-claims').replaceAll('-', '_')
    const table = payload.db.tables[payload.db.tableNameMap.get(key) ?? key]
    const { hooks } = payload.collections[collectionPrefix + '-claims'].config
    const original = hooks.afterRead
    let retained
    const ids = created.occurrences.map(row => row.receipt.id)
    try {
      const session = payload.db.sessions[await req.transactionID].db
      const select = t.mock.method(session, 'select')
      const claims = () => select.mock.calls.filter(({ arguments: [columns] }) => columns?.body === table.body).length
      await joined.seriesTransaction(owner.principal, true, async journal => {
        await journal.load(seriesId, false)
        retained = journal.store.claim
        for (const id of ids) assert.equal((await retained(id)).id, id)
        assert.equal(claims(), 1)
        hooks.afterRead = [({ doc }) => ({ ...doc, body: { ...doc.body, custom: true } })]
        for (const id of ids) assert.equal((await retained(id)).custom, true)
        assert.equal(claims(), 1)
      })
      await assert.rejects(retained(ids[0]), { code: 'transaction_lost' })
    } finally {
      hooks.afterRead = original
      await killTransaction(req)
    }
    const view = await sdk.get({ seriesId })
    assert.deepEqual(view.occurrences.map(row => row.booking.id), ids)
  })

  for (const other of [{ ...owner, principal: 'other' }, { ...owner, scope: 'other' }])
    await assert.rejects(createSeriesClient(transport(other)).get({ seriesId }), { status: 404 })
  const change = { seriesId, revision: 1, index: 0, bookingRevision: 1, action: 'reschedule',
    startTime: '2032-01-05T12:00Z', key: 'exception' }
  const attempts = await Promise.allSettled([change, { ...change, key: 'racing' }].map(data => sdk.changeOccurrence(data)))
  assert.equal(attempts.filter(result => result.status === 'fulfilled').length, 1)
  assert.equal(attempts.find(result => result.status === 'rejected').reason.code, 'stale_revision')
  const changed = attempts.find(result => result.status === 'fulfilled').value
  if (attempts[1].status === 'fulfilled') change.key = 'racing'
  assert.deepEqual(await sdk.changeOccurrence(change), changed)
  await assert.rejects(sdk.changeOccurrence({ ...change, key: 'stale' }), { code: 'stale_revision' })
  const snapshot = await counts()
  const move = await previewWithCatalog(() => sdk.previewMove({ seriesId, shift: { days: 1, time: '09:00' } }))
  assert.equal(move.available, true)
  assert.deepEqual(move.skipped, [{ index: 0, reason: 'exception' }])
  assert.deepEqual(await counts(), snapshot)
  const moved = await sdk.reschedule({ ...move.command, key: 'move' })
  assert.equal(moved.occurrences.length, 2)
  const cancel = await sdk.previewCancellation({ seriesId })
  await sdk.cancel({ ...cancel.command, key: 'cancel' })
  const final = await sdk.get({ seriesId })
  assert.deepEqual(final.occurrences.map(row => row.booking.status), ['pending','cancelled','cancelled'])
  assert.equal(final.revision, 4)

  const assigned = createSeriesClient(payloadTransport(payload, configureSeries(layout, true).endpoints, { ...owner, offering: definition.id }))
  const team = await assigned.create({
    key: 'team', rule, sameAssignee: true, autoAssign: 'doctor',
    plan: { ...visits([{ ...stage, service: 'other' }]), definition },
  })
  await assert.rejects(assigned.changeOccurrence(change), { status: 404 })
  const view = await assigned.get({ seriesId: team.seriesId })
  assert.ok(view.occurrences.every(row => row.booking.plan.steps[0].resourceIds[0] === team.assignee))
  const batch = await assigned.previewCancellation({ seriesId: team.seriesId })
  assert.equal((await assigned.cancel({ ...batch.command, key: 'end' })).occurrences.length, 3)
}
