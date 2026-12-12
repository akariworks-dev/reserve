import type { Payload } from 'payload'

import config from '@payload-config'
import { createLocalReq, getPayload, ValidationError } from 'payload'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'

import { planRental, planSeries, planStay } from '../src/api.js'
let payload: Payload
const collection = 'reservations'
const guest = { name: 'Guest', phone: '+12025550129' }
const date = '2037-01-05'
const at = (t: string) => date + 'T' + t + ':00.000Z'
const service = async (data = {}) =>
  (
    await payload.create({
      collection: 'services',
      data: { name: 'Lesson', bufferTimeAfter: 0, bufferTimeBefore: 0, duration: 60, ...data },
    })
  ).id
const resource = async (data = {}) =>
  (await payload.create({ collection: 'resources', data: { name: 'Room', quantity: 1, ...data } }))
    .id
const schedule = (id: number | string) =>
  payload.create({
    collection: 'schedules',
    data: {
      name: 'Monday',
      recurringSlots: [{ day: 'mon', endTime: '17:00', startTime: '08:00' }],
      resource: id,
      scheduleType: 'recurring',
    },
  })
async function route(path: string, body: Record<string, unknown>) {
  const endpoints = payload.config.endpoints
  const endpoint = endpoints && endpoints.find((e) => e.path === '/reserve/' + path)
  if (!endpoint) {
    throw Error(path)
  }
  const req = await createLocalReq({}, payload)
  Object.assign(req, {
    url: 'http://localhost/?' + new URLSearchParams(body as Record<string, string>).toString(),
  })
  req.json = () => Promise.resolve(structuredClone(body))
  return endpoint.handler(req)
}
beforeAll(async () => {
  payload = await getPayload({ config })
})
afterEach(() => {
  vi.restoreAllMocks()
})
afterAll(async () => {
  await payload.destroy()
})

test('public offers discard past starts and unoffered services before checkout', async () => {
  const other = await service(),
    primary = await service()
  const room = await resource({ services: [primary] })
  await schedule(room)
  for (const path of ['slots', 'availability']) {
    const query = (day: string, id: number | string) =>
      route(path, { date: day, resource: room, service: id }).then((res) => res.json())
    expect((await query(date, primary)).slots.length).toBeGreaterThan(0)
    expect(await query(date, other)).toMatchObject({ reason: 'service_not_offered', slots: [] })
    expect(await query('2024-01-01', primary)).toMatchObject({ reason: 'past', slots: [] })
  }
})
test('a flexible hold requires the same explicit end as a booking', async () => {
  const input = {
    resource: await resource(),
    service: await service({ durationType: 'flexible' }),
    startTime: at('09:00'),
  }
  expect((await route('hold', input)).status).toBe(400)
  const plan = { ...input, endTime: at('10:30') }
  const held = await route('hold', plan)
  expect(held.status).toBe(201)
  expect(
    (await route('book', { ...plan, guest, holdToken: (await held.json()).token })).status,
  ).toBe(201)
})
test('a host transformation is checked against the occupied slot', async () => {
  const input = {
    guest,
    resource: await resource(),
    service: await service(),
    startTime: at('10:00'),
  }
  await payload.create({ collection, data: input })
  await expect(
    payload.create({
      collection,
      context: { testMoveTo: at('10:00') },
      data: { ...input, startTime: at('11:00') },
    }),
  ).rejects.toBeInstanceOf(ValidationError)
  expect(
    (await payload.count({ collection, where: { resource: { equals: input.resource } } }))
      .totalDocs,
  ).toBe(1)
})
test('response selection cannot manufacture or suppress status callbacks', async () => {
  const input = {
    guest,
    resource: await resource(),
    service: await service(),
    startTime: at('10:00'),
  }
  const { id } = await payload.create({ collection, data: input })
  const observe = vi.fn()
  const edit = (data: Record<string, unknown>) =>
    payload.update({
      id,
      collection,
      context: { testObserve: observe },
      data,
      select: { notes: true },
    })
  await edit({ notes: 'first' })
  expect(observe).not.toHaveBeenCalled()
  expect(await edit({ status: 'confirmed' })).not.toHaveProperty('status')
  expect(observe.mock.calls).toEqual([['pending', 'confirmed'], ['confirmed']])
})
test.each(['book', 'hold'])(
  'a catalog change while %s waits for locks cannot leave a stale claim',
  async (path) => {
    const chair = await resource(),
      room = await resource(),
      s = await service()
    const startTime = at('10:00')
    await payload.create({
      collection,
      data: { guest, resource: chair, service: await service(), startTime },
    })
    const update = payload.db.updateOne.bind(payload.db)
    let changed = false
    vi.spyOn(payload.db, 'updateOne').mockImplementation(async (args) => {
      if (!changed && args.collection === 'resources' && args.data?.bookingLock) {
        changed = true
        // SQLite serializes writers before this point. Inject the same new catalog
        // state on its own connection. Other adapters use an independent writer.
        await payload.update({
          id: s,
          collection: 'services',
          data: { duration: 90, requiredResources: [chair] },
          ...(process.env.SQLITE && { req: args.req }),
        })
      }
      return update(args)
    })
    const outcome = await route(path, { guest, resource: room, service: s, startTime }).then(
      (r) => r.status,
      (e: { status?: number } & Error) => e.status,
    )
    expect(changed).toBe(true)
    expect([400, 409]).toContain(outcome)
    for (const slug of [collection, 'reservation-holds'] as const) {
      expect(
        (await payload.count({ collection: slug, where: { resource: { equals: room } } }))
          .totalDocs,
      ).toBe(0)
    }
  },
)
test('a series holds every weekly class and frees the time between classes', async () => {
  const room = await resource({ capacityMode: 'per-guest', quantity: 3 })
  const lesson = await service()
  const plan = planSeries({
    count: 3,
    durationMinutes: 60,
    everyDays: 7,
    first: { date, time: '11:00' },
    guestCount: 3,
    resource: room,
    service: lesson,
    timeZone: 'Europe/Warsaw',
  })
  const response = await route('hold', plan)
  expect(response.status).toBe(201)
  const input = { resource: room, service: lesson }
  expect((await route('hold', { ...input, startTime: '2037-01-12T10:00:00Z' })).status).toBe(409)
  expect((await route('hold', { ...input, startTime: '2037-01-12T12:00:00Z' })).status).toBe(201)
  expect(
    (await route('book', { ...plan, guest, holdToken: (await response.json()).token })).status,
  ).toBe(201)
})

test('late field transformations roll back before callbacks and event delivery', async () => {
  const room = await resource(),
    s = await service()
  const input = { guest, resource: room, service: s, startTime: at('10:00') }
  const before = await payload.count({ collection: 'reservation-outbox' })
  await expect(
    payload.create({ collection, context: { testLateMove: at('09:00') }, data: input }),
  ).rejects.toMatchObject({ status: 409 })
  expect(
    (await payload.count({ collection, where: { resource: { equals: room } } })).totalDocs,
  ).toBe(0)
  expect((await payload.count({ collection: 'reservation-outbox' })).totalDocs).toBe(
    before.totalDocs,
  )
})

test('waiting for the resource lock does not spend the customer hold TTL', async () => {
  const input = { resource: await resource(), service: await service(), startTime: at('10:00') }
  const update = payload.db.updateOne.bind(payload.db)
  let lockedAt = 0
  vi.spyOn(payload.db, 'updateOne').mockImplementation(async (args) => {
    const row = await update(args)
    if (args.collection === 'resources' && args.data?.bookingLock) {
      await new Promise((resolve) => setTimeout(resolve, 10))
      lockedAt = Date.now()
    }
    return row
  })
  const held = await route('hold', input)
  expect(held.status).toBe(201)
  expect(lockedAt).toBeGreaterThan(0)
  expect(Date.parse((await held.json()).expiresAt)).toBeGreaterThanOrEqual(lockedAt + 600000)
})

test('overnight and elapsed requests keep their exact checkout instants through conversion', async () => {
  const shared = {
    resource: await resource(),
    service: await service({ durationType: 'flexible' }),
  }
  const night = planStay({
    ...shared,
    arrival: { date: '2030-03-30', time: '15:00' },
    departure: { date: '2030-03-31', time: '15:00' },
    timeZone: 'Europe/Warsaw',
  })
  const rental = planRental({ ...shared, durationMinutes: 90, start: new Date(night.endTime!) })
  for (const plan of [night, rental]) {
    const held = await route('hold', plan)
    expect(held.status).toBe(201)
    const result = await route('book', { ...plan, guest, holdToken: (await held.json()).token })
    expect(result.status).toBe(201)
    expect(await result.json()).toMatchObject({ endTime: plan.endTime, startTime: plan.startTime })
  }
})
