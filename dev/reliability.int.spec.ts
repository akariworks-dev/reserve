import type { Payload, PayloadRequest } from 'payload'

import config from '@payload-config'
import { createLocalReq, getPayload, initTransaction, killTransaction } from 'payload'
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'

import type { DispatchOptions } from '../src/application/dispatchReservationEvents.js'

import { dispatchReservationEvents } from '../src/adapters/payload/dispatch.js'
import { inspectReservationQueue, outboxStore } from '../src/adapters/payload/outbox.js'
import { resolveConfig } from '../src/defaults.js'
import { acquireBookingLock } from '../src/hooks/reservations/acquireBookingLock.js'
import { externalBusyPolicy, externalBusyState } from './helpers/externalBusyState.js'

let payload: Payload
let runner: DispatchOptions['runner']
function dispatch(db: Payload, options: DispatchOptions) {
  return dispatchReservationEvents(db, { ...options, runner })
}

const collection = 'reservation-outbox'
const guest = { name: 'Guest', phone: '+12025550129' }
const at = (time: string) => '2037-01-05T' + time + ':00.000Z'
beforeAll(async () => {
  if (process.env.RESERVE_EFFECT_PILOT === '1') {
    // The standalone pilot compiles with its own TS and Node requirements.
    const path = '../examples/effect-worker/build/examples/effect-worker/runner.mjs'
    runner = (await import(path)).deliverWithEffect as DispatchOptions['runner']
    expect(runner).toBeTypeOf('function')
  }
  payload = await getPayload({ config })
})
beforeEach(async () => {
  await payload.delete({ collection, where: {} })
})
afterEach(() => {
  vi.restoreAllMocks()
  externalBusyState.throwError = false
  delete externalBusyPolicy.failureMode
  delete externalBusyPolicy.maxAgeMs
})
afterAll(async () => {
  await payload.destroy()
})

async function route(path: string, body: unknown) {
  const endpoints = payload.config.endpoints
  const endpoint = endpoints && endpoints.find((e) => e.path === '/reserve/' + path)
  if (!endpoint) {
    throw new Error('Missing endpoint ' + path)
  }
  return endpoint.handler({
    headers: new Headers(),
    json: () => Promise.resolve(body),
    payload,
    url: 'http://localhost/?' + new URLSearchParams(body as Record<string, string>).toString(),
    user: null,
  } as PayloadRequest)
}
async function fixture() {
  const resource = async () =>
    (await payload.create({ collection: 'resources', data: { name: 'Room', quantity: 1 } })).id
  const service = async (data = {}) =>
    (
      await payload.create({
        collection: 'services',
        data: { name: 'Visit', bufferTimeAfter: 0, bufferTimeBefore: 0, duration: 60, ...data },
      })
    ).id
  const input = { resource: await resource(), service: await service(), startTime: at('10:00') }
  const book = () =>
    payload.create({ collection: 'reservations', data: { ...input, guest, revision: 123 } })
  return { book, input, resource, service }
}

test('revisions protect notes and transitions, events contain only the committed changes', async () => {
  const { book } = await fixture()
  const { id, revision } = await book()
  expect(revision).toBe(1)
  const edit = (expectedRevision: number, data: Record<string, unknown>) =>
    payload.update({ id, collection: 'reservations', context: { expectedRevision }, data })
  expect((await edit(1, { notes: 'private note', revision: 777 })).revision).toBe(2)
  await expect(edit(1, { notes: 'stale' })).rejects.toMatchObject({ status: 409 })
  expect((await edit(2, { status: 'confirmed' })).revision).toBe(3)
  const rows = (await payload.find({ collection, limit: 0 })).docs
  expect(rows).toHaveLength(3)
  expect(rows.map((r) => r.event)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ type: 'reservation.created', reservationId: id, revision: 1 }),
      expect.objectContaining({ type: 'reservation.updated', revision: 2 }),
      expect.objectContaining({
        type: 'reservation.statusChanged',
        previousStatus: 'pending',
        revision: 3,
        status: 'confirmed',
      }),
    ]),
  )
  for (const secret of [guest.phone, 'private note', 'cancellationToken']) {
    expect(JSON.stringify(rows)).not.toContain(secret)
  }
})
test('mandatory revisions reject missing or malformed conditions before any lock', async () => {
  const guard = acquireBookingLock(resolveConfig({ reservationVersioning: 'required' }))
  const run = (headers: Headers) =>
    guard({
      context: {},
      data: {},
      operation: 'update',
      originalDoc: { revision: 1 },
      req: { headers, transactionID: 'txn' },
    } as never)
  await expect(run(new Headers())).rejects.toMatchObject({ status: 428 })
  await expect(run(new Headers({ 'if-match': '*' }))).rejects.toMatchObject({ status: 400 })
  await expect(run(new Headers({ 'if-match': '"0"' }))).rejects.toMatchObject({ status: 409 })
})
test('outer rollback discards the booking and its event', async () => {
  const { input } = await fixture()
  const req = await createLocalReq({}, payload)
  await initTransaction(req)
  try {
    await payload.create({ collection: 'reservations', data: { ...input, guest }, req })
    expect(
      await payload.db.findOne({ collection, req, where: { state: { equals: 'pending' } } }),
    ).toBeTruthy()
  } finally {
    await killTransaction(req)
  }
  expect((await payload.count({ collection })).totalDocs).toBe(0)
  expect(
    (
      await payload.count({
        collection: 'reservations',
        where: { resource: { equals: input.resource } },
      })
    ).totalDocs,
  ).toBe(0)
})
test('two workers race for one event and send outside the claiming transaction', async () => {
  const { book } = await fixture()
  await book()
  const deliver = vi.fn(async () => {
    await new Promise((r) => setTimeout(r, 20))
  })
  const results = await Promise.all([
    dispatch(payload, { deliver }),
    dispatch(payload, { deliver }),
  ])
  expect(results[0].delivered + results[1].delivered).toBe(1)
  expect(deliver).toHaveBeenCalledTimes(1)
  expect((await dispatch(payload, { deliver })).delivered).toBe(0)
})
test('expired leases recover the same event and stale workers cannot settle a new claim', async () => {
  const { book } = await fixture()
  await book()
  const store = outboxStore(payload, collection)
  const [id] = await store.due(1)
  const first = await store.claim(id, 'lost', 30000)
  expect(await store.due(1)).toEqual([])
  await payload.db.updateOne({ id, collection, data: { availableAt: new Date(0).toISOString() } })
  const second = await store.claim(id, 'new', 30000)
  expect(second?.event.eventId).toBe(first?.event.eventId)
  expect(second?.attempts).toBe(2)
  expect(await store.settle(id, 'lost', 'dead', 0)).toBeNull()
  expect(await store.settle(id, 'new', 'delivered', 0)).toMatchObject({ state: 'delivered' })
})
test('timeout aborts the delivery, retries persist, and permanent failures stop', async () => {
  const { book } = await fixture()
  await book()
  let aborted = false
  const ids: string[] = []
  const first = await dispatch(payload, {
    deliver: (event, { signal }) =>
      new Promise<void>(() => {
        ids.push(event.eventId)
        signal.addEventListener('abort', () => {
          aborted = true
        })
      }),
    retryDelayMs: 1,
    timeoutMs: 20,
  })
  expect(aborted).toBe(true)
  expect(first.retried).toBe(1)
  await new Promise((r) => setTimeout(r, 10))
  const second = await dispatch(payload, {
    deliver: (event) => {
      ids.push(event.eventId)
      return Promise.resolve('discard' as const)
    },
  })
  expect(second.dead).toBe(1)
  expect(ids[1]).toBe(ids[0])
  expect(await outboxStore(payload, collection).due(1)).toEqual([])
})
test('a calendar outage rejects offers, holds and bookings with a retryable 503', async () => {
  const { input } = await fixture()
  await payload.create({
    collection: 'schedules',
    data: {
      name: 'Monday',
      recurringSlots: [{ day: 'mon', endTime: '17:00', startTime: '08:00' }],
      resource: input.resource,
      scheduleType: 'recurring',
    },
  })
  externalBusyPolicy.failureMode = 'reject'
  externalBusyState.throwError = true
  for (const path of ['slots', 'availability', 'hold', 'book']) {
    const res = await route(path, { ...input, date: '2037-01-05', guest })
    expect(res.status, path).toBe(503)
    expect(await res.json()).toEqual({ error: 'calendar_unavailable', retryable: true })
  }
  expect((await payload.count({ collection })).totalDocs).toBe(0)
  externalBusyState.throwError = false
  expect((await route('book', { ...input, guest })).status).toBe(201)
})
test('a multi-stage hold covers disjoint services, pools and guest units and converts exactly once', async () => {
  const { input, resource, service } = await fixture()
  const room = await resource()
  const seats = (
    await payload.create({
      collection: 'resources',
      data: { name: 'Seats', capacityMode: 'per-guest', quantity: 3 },
    })
  ).id
  const lesson = await service({ duration: 90, requiredResources: [seats] })
  const extra = { guestCount: 2, resource: room, service: lesson, startTime: at('14:00') }
  const body = { ...input, items: [extra] }
  const res = await route('hold', body)
  expect(res.status).toBe(201)
  const { token } = await res.json()
  await expect(payload.delete({ id: lesson, collection: 'services' })).rejects.toMatchObject({
    status: 400,
  })
  expect(
    (await route('hold', { ...input, guestCount: 2, resource: seats, startTime: at('15:00') }))
      .status,
  ).toBe(409)
  expect((await route('hold', { ...input, resource: room, startTime: at('12:00') })).status).toBe(
    201,
  )
  expect((await route('book', { ...input, guest, holdToken: token })).status).toBe(409)
  const checkout = { ...body, guest, holdToken: token }
  expect(
    (await route('book', { ...checkout, items: [extra, { ...input, startTime: at('17:00') }] }))
      .status,
  ).toBe(409)
  expect((await route('book', checkout)).status).toBe(201)
  expect((await route('book', checkout)).status).toBe(409)
  expect((await payload.count({ collection })).totalDocs).toBe(1)
})
test('a conflict on a later stage leaves no partial hold, release frees every stage', async () => {
  const { input, resource } = await fixture()
  const later = { ...input, resource: await resource(), startTime: at('16:00') }
  const { token } = await (await route('hold', later)).json()
  const bundle = { ...input, items: [later] }
  expect((await route('hold', bundle)).status).toBe(409)
  expect(
    (
      await payload.count({
        collection: 'reservation-holds',
        where: { resource: { equals: input.resource } },
      })
    ).totalDocs,
  ).toBe(0)
  await route('hold/release', { token })
  const held = await route('hold', bundle)
  expect(held.status).toBe(201)
  expect((await route('hold/release', { token: (await held.json()).token })).status).toBe(200)
  expect((await route('hold', later)).status).toBe(201)
  expect((await route('hold', input)).status).toBe(201)
})

test('outbox insert failure rolls back the reservation and restores the entire hold', async () => {
  const { input, resource } = await fixture()
  const plan = {
    ...input,
    items: [{ ...input, resource: await resource(), startTime: at('15:00') }],
  }
  const { token } = await (await route('hold', plan)).json()
  const create = payload.db.create.bind(payload.db)
  const spy = vi.spyOn(payload.db, 'create').mockImplementation(async (args) => {
    if (args.collection === collection) {
      throw new Error('injected outbox failure')
    }
    return create(args)
  })
  const checkout = { ...plan, guest, holdToken: token }
  await expect(route('book', checkout)).rejects.toThrow('injected outbox failure')
  spy.mockRestore()
  expect(
    (
      await payload.count({
        collection: 'reservations',
        where: { resource: { equals: input.resource } },
      })
    ).totalDocs,
  ).toBe(0)
  expect((await route('hold', plan)).status).toBe(409)
  expect((await route('book', checkout)).status).toBe(201)
})

test('two packages with different primary resources cannot share the same later stage', async () => {
  const { input, resource } = await fixture()
  const items = [{ ...input, resource: await resource(), startTime: at('18:00') }]
  const other = await resource()
  const responses = await Promise.all(
    [input.resource, other].map((id) => route('hold', { ...input, items, resource: id })),
  )
  expect(responses.map((res) => res.status).sort()).toEqual([201, 409])
  const winner = responses.findIndex((res) => res.status === 201)
  const { token } = await responses[winner].json()
  const { docs } = await payload.find({
    collection: 'reservation-holds',
    where: { token: { equals: token } },
  })
  await payload.db.updateOne({
    id: docs[0].id,
    collection: 'reservation-holds',
    data: { expiresAt: new Date(0).toISOString() },
  })
  expect(
    (
      await route('book', {
        ...input,
        guest,
        holdToken: token,
        items,
        resource: [input.resource, other][winner],
      })
    ).status,
  ).toBe(409)
  expect((await route('hold', { ...input, items })).status).toBe(201)
})

test('response field selection does not change the stored event', async () => {
  const { input } = await fixture()
  const { id } = await payload.create({
    collection: 'reservations',
    data: { ...input, guest },
    select: { notes: true },
  })
  await payload.update({
    id,
    collection: 'reservations',
    data: { status: 'confirmed' },
    select: { notes: true },
  })
  expect((await payload.find({ collection })).docs.map((row) => row.event)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        type: 'reservation.created',
        reservationId: id,
        revision: 1,
        status: 'pending',
      }),
      expect.objectContaining({
        type: 'reservation.statusChanged',
        previousStatus: 'pending',
        revision: 2,
        status: 'confirmed',
      }),
    ]),
  )
})

test('a stopped worker leaves the event pending and a failed final attempt moves it to dead', async () => {
  const { book } = await fixture()
  await book()
  const controller = new AbortController()
  const result = await dispatch(payload, {
    deliver: () => new Promise<never>(() => controller.abort()),
    maxAttempts: 1,
    retryDelayMs: 1,
    signal: controller.signal,
  })
  expect(result.retried).toBe(1)
  await new Promise((resolve) => setTimeout(resolve, 10))
  const send = vi.fn(() => Promise.reject(new Error('offline')))
  expect((await dispatch(payload, { deliver: send, maxAttempts: 2 })).dead).toBe(1)
  expect((await dispatch(payload, { deliver: send })).delivered).toBe(0)
  expect(send).toHaveBeenCalledTimes(1)
})

test('requesting an unknown later resource cannot leave a partial hold', async () => {
  const { input, resource } = await fixture()
  const missing = await resource()
  await payload.delete({ id: missing, collection: 'resources' })
  const response = await route('hold', {
    ...input,
    items: [{ ...input, resource: missing, startTime: at('15:00') }],
  })
  expect(response.status).toBe(409)
  expect((await route('hold', input)).status).toBe(201)
})

test('a later revision cannot overtake an earlier retry or lease', async () => {
  const { book } = await fixture()
  const { id } = await book()
  await payload.update({ id, collection: 'reservations', data: { status: 'confirmed' } })
  const store = outboxStore(payload, collection)
  const [first, second] = (await payload.find({ collection, sort: 'revision' })).docs
  const wake = () =>
    payload.db.updateOne({
      id: second.id,
      collection,
      data: { availableAt: new Date(0).toISOString() },
    })
  expect(await store.claim(second.id, 'early', 30000)).toBeNull()
  expect(await store.claim(first.id, 'owner', 30000)).toMatchObject({ attempts: 1 })
  await wake()
  expect(await store.claim(second.id, 'early', 30000)).toBeNull()
  await store.settle(first.id, 'owner', 'pending', 60000)
  await wake()
  expect(await store.claim(second.id, 'early', 30000)).toBeNull()
  await payload.db.updateOne({
    id: first.id,
    collection,
    data: { availableAt: new Date(0).toISOString() },
  })
  await store.claim(first.id, 'retry', 30000)
  await store.settle(first.id, 'retry', 'delivered', 0)
  await wake()
  expect(await store.claim(second.id, 'next', 30000)).toMatchObject({
    attempts: 1,
    event: { revision: 2 },
  })
})

test('worker health exposes counts without event contents and survives instrumentation failure', async () => {
  const { book } = await fixture()
  await book()
  expect(await inspectReservationQueue(payload)).toMatchObject({ dead: 0, due: 1, leased: 0 })
  const result = await dispatch(payload, {
    deliver: () => Promise.resolve('discard' as const),
    telemetry: {
      start: () => () => {
        throw Error('offline')
      },
    },
  })
  expect(result.dead).toBe(1)
  expect(await inspectReservationQueue(payload)).toEqual({
    dead: 1,
    due: 0,
    leased: 0,
    oldestDueMs: 0,
  })
})
