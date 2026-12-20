import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { initTransaction, killTransaction } from 'payload'
import { createPayloadStorage, reservationPlugin } from '@akariworks/reserve-payload'
import { reservationSeriesPlugin } from '@akariworks/reserve-payload/series'
import { createSeriesClient } from '@akariworks/reserve-sdk/series'
import { createReserveClient } from '@akariworks/reserve-sdk'
import { localRequest } from '../payload/request.js'
import { catalog, stage, visits } from './fixtures.js'

const collectionPrefix = 'calendar-v2'
const authorize = req => req.user
const definition = { id: 'consultation', version: 1 }
export function configureSeries(layout, team = false) {
  return reservationSeriesPlugin({ collectionPrefix, layout, authorize, authorizeSeries: authorize,
    pendingUntil: 'start', outbox: ['calendar'],
    definitions: team ? [{ ...definition, steps: [{ key: 'doctor', serviceId: 'other', assignment: 'least-loaded',
      resources: { anyOf: ['staff0', 'staff1'] } }] }] : undefined, })({})
}

export async function testSeries(payload, layout, t) {
  assert.equal(reservationPlugin({ authorize })({}).endpoints.length, 13)
  const { endpoints } = configureSeries(layout)
  assert.equal(endpoints.length, 21)
  const scope = randomUUID()
  const owner = { scope, principal: 'customer' }
  const store = createPayloadStorage(payload, { scope, layout, collectionPrefix })
  await store.seed(catalog())
  const transport = (user, req = {}, routes = endpoints) => ({
    fetch: async (url, init) => {
      const endpoint = routes.find(e => '/api' + e.path === url)
      assert.equal(endpoint.method, 'post')
      const response = await endpoint.handler(Object.assign(req, { payload, user, headers: new Headers(init.headers), json: async () => JSON.parse(init.body) }))
      assert.equal(response.headers.get('cache-control'), 'no-store')
      return response
    },
  })
  const preview = endpoints.find(e => e.path === '/reserve/series/preview')
  const malformed = type => preview.handler(new Request('https://clinic.test/api' + preview.path,
    { method: 'POST', headers: { 'Content-Type': type }, body: '{' }))
  assert.equal((await malformed('text/plain')).status, 415)
  assert.equal((await malformed('application/json; charset=utf-8')).status, 400)
  const sdk = createSeriesClient(transport(owner))
  const single = createReserveClient(transport(owner))
  const rule = { first: '2032-01-05', time: '09:00', timeZone: 'UTC', frequency: 'daily', count: 3 }
  const input = { rule, plan: visits([stage]) }
  const command = { ...input, key: 'buy' }
  const counts = () => Promise.all(['series','claims','allocations','commands','events','deliveries'].map(async name =>
    (await payload.count({ collection: collectionPrefix + '-' + name, overrideAccess: true,
      where: { scope: { equals: scope } } })).totalDocs))
  const delegate = createSeriesClient(transport({ ...owner, owner: 'other', grants: { actForOwner: true } }))
  await assert.rejects(delegate.create(command), { status: 403 })
  await assert.rejects(sdk.create({ ...command, principal: 'other' }), { code: 'unknown_field' })
  await assert.rejects(createSeriesClient(transport(null)).preview(input), { status: 403 })
  await assert.rejects(sdk.preview({ ...input, rule: { ...rule, count: 101 } }), { code: 'invalid_rule' })
  // Both previews must reuse the catalog within their own read transaction.
  async function previewWithCatalog(run) {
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
    }
  }
  assert.equal((await previewWithCatalog(() => sdk.preview(input))).available, true)
  const gap = { rule: { ...rule, first: '2032-03-26', time: '02:30',
    timeZone: 'Europe/Warsaw', exclude: ['2032-03-27'] }, plan: input.plan }
  for (const call of [() => sdk.preview(gap), () => sdk.create({ ...gap, key: 'gap' })]) {
    await assert.rejects(call, { status: 400, code: 'invalid_rule', occurrence: 2 })
  }
  const req = await localRequest(payload)
  await initTransaction(req)
  try {
    await createSeriesClient(transport(owner, req)).create(command)
  } finally {
    await killTransaction(req)
  }
  assert.deepEqual(await counts(), [0,0,0,0,0,0])
  const blocker = await single.bookings.create({ key: 'single',
    plan: visits([{ ...stage, startTime: '2032-01-07T09:00Z' }]) })
  const before = await counts()
  // The host must receive a thrown error even after earlier visits have been
  // written. Returning an HTTP response here could allow a partial commit.
  const checkout = await localRequest(payload)
  await initTransaction(checkout)
  try {
    const route = endpoints.find(e => e.path === '/reserve/series/create')
    const joined = Object.assign(checkout, {
      user: owner, headers: new Headers({ 'Content-Type': 'application/json' }), json: async () => command,
    })
    await assert.rejects(route.handler(joined), { code: 'slot_taken', occurrence: 2 })
  } finally {
    await killTransaction(checkout)
  }
  assert.deepEqual(await counts(), before)
  await assert.rejects(sdk.create(command), { code: 'slot_taken', occurrence: 2 })
  assert.deepEqual(await counts(), before)
  await single.bookings.cancel({ id: blocker.id, revision: blocker.revision, key: 'free' })
  const [created, replay] = await Promise.all([sdk.create(command), sdk.create(command)])
  assert.deepEqual(created, replay)
  await assert.rejects(sdk.create({ ...command, rule: { ...rule, count: 2 } }), { code: 'key_reused' })
  const { seriesId } = created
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

  const assigned = createSeriesClient(transport({ ...owner, offering: definition.id }, {}, configureSeries(layout, true).endpoints))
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
