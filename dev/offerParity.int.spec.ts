import type { Payload } from 'payload'

import config from '@payload-config'
import { getPayload, ValidationError } from 'payload'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'

import { resolveConfig } from '../src/defaults.js'
import { createCheckAvailabilityEndpoint } from '../src/endpoints/checkAvailability.js'
import { createBookingEndpoint } from '../src/endpoints/createBooking.js'
import { createGetSlotsEndpoint } from '../src/endpoints/getSlots.js'
import { createHoldSlotEndpoint } from '../src/endpoints/holdSlot.js'
import { createReleaseSlotEndpoint } from '../src/endpoints/releaseSlot.js'

let payload: Payload
beforeAll(async () => {
  payload = await getPayload({ config })
})
afterAll(async () => {
  await payload.destroy()
})

const options = resolveConfig({ allowGuestBooking: true, slotHolds: { enabled: true } })
const day = '2035-01-08' // Monday
const at = (hour: string) => day + 'T' + hour + ':00.000Z'

async function scenario(tag: string) {
  const add = async (slug: string, data: Record<string, unknown>) =>
    (await payload.create({ collection: slug as 'users', data: data as never })).id
  const resource = await add('resources', { name: tag, active: true, quantity: 1 })
  const schedule = (props = {}) =>
    add('schedules', {
      name: tag,
      active: true,
      recurringSlots: [{ day: 'mon', endTime: '17:00', startTime: '09:00' }],
      resource,
      scheduleType: 'recurring',
      ...props,
    })
  await schedule()
  const service = (props = {}) =>
    add('services', {
      name: tag,
      active: true,
      bufferTimeAfter: 0,
      bufferTimeBefore: 0,
      duration: 60,
      ...props,
    })
  const plain = await service()
  const list = async (id = plain) => {
    const url =
      'http://localhost/?' +
      new URLSearchParams({ date: day, resource: String(resource), service: String(id) }).toString()
    const offers = []
    for (const endpoint of [createGetSlotsEndpoint, createCheckAvailabilityEndpoint]) {
      const response = await endpoint(options).handler({ payload, url, user: null } as never)
      expect(response.status).toBe(200)
      offers.push((await response.json()).slots as { end: string; start: string }[])
    }
    expect(offers[0]).toEqual(offers[1])
    return offers[0]
  }
  const post = (endpoint: typeof createBookingEndpoint, hour: string, id = plain) =>
    endpoint(options).handler({
      json: () =>
        Promise.resolve({
          guest: { name: 'Test', phone: '+12025550123' },
          resource,
          service: id,
          startTime: at(hour),
        }),
      payload,
      user: null,
    } as never)
  return {
    add,
    book: (hour: string, id = plain) => post(createBookingEndpoint, hour, id),
    hold: (hour: string, id = plain) => post(createHoldSlotEndpoint, hour, id),
    list,
    plain,
    resource,
    schedule,
    service,
  }
}

test('an exception on any active schedule closes the day for offers, holds and public writes', async () => {
  const { book, hold, list, schedule } = await scenario('closure')
  await schedule({ exceptions: [{ date: at('00:00') }] })
  expect(await list()).toEqual([])
  await expect(book('14:00')).rejects.toBeInstanceOf(ValidationError)
  expect((await (await hold('15:00')).json()).error).toBe('outside_schedule')
})

test('the buffered tail of an active hold blocks a touching booking', async () => {
  const { book, hold, list, service } = await scenario('tail')
  expect((await hold('10:00', await service({ bufferTimeAfter: 30 }))).status).toBe(201)
  expect((await list()).some((s) => s.start === at('11:00'))).toBe(false)
  await expect(book('11:00')).rejects.toBeInstanceOf(ValidationError)
  expect((await book('11:30')).status).toBe(201)
})

test('a later hold with a setup buffer conflicts with an earlier hold and booking', async () => {
  const { book, hold, service } = await scenario('setup')
  expect((await hold('12:00', await service({ bufferTimeBefore: 30 }))).status).toBe(201)
  expect((await hold('11:00')).status).toBe(409)
  await expect(book('11:00')).rejects.toBeInstanceOf(ValidationError)
  expect((await book('10:30')).status).toBe(201)
})

test('full-day offers use the same end as the write', async () => {
  const { book, list, service } = await scenario('full')
  const id = await service({ durationType: 'full-day' })
  const offers = await list(id)
  const saved = await book('09:00', id)
  expect(saved.status).toBe(201)
  expect(offers).toEqual([{ end: (await saved.json()).endTime, start: at('09:00') }])
})

test('full-day checks include occupancy beyond closing time', async () => {
  const { list, plain, resource, service } = await scenario('after shift')
  await payload.create({
    collection: 'reservations' as 'users',
    data: {
      guest: { name: 'Test', phone: '+12025550123' },
      resource,
      service: plain,
      startTime: at('18:00'),
    } as never,
  })
  expect(await list(await service({ durationType: 'full-day' }))).toEqual([])
})

test('inactive resources cannot be held', async () => {
  const { hold, resource } = await scenario('inactive')
  await payload.update({
    id: resource,
    collection: 'resources' as 'users',
    data: { active: false } as never,
  })
  expect((await (await hold('10:00')).json()).error).toBe('resource_inactive')
})

test.each([1, 5, 10])('bounded Local API reads for %i resources', async (size) => {
  const { add, book, resource, schedule, service } = await scenario('bundle')
  const requiredResources = []
  for (let i = 1; i < size; i++) {
    const id = await add('resources', { name: 'Required ' + String(i), active: true, quantity: 1 })
    await schedule({ resource: id })
    requiredResources.push(id)
  }
  const id = await service({ requiredResources })
  const url =
    'http://localhost/?' +
    new URLSearchParams({ date: day, resource: String(resource), service: String(id) }).toString()
  const spies = [
    vi.spyOn(payload, 'find'),
    vi.spyOn(payload, 'findByID'),
    vi.spyOn(payload, 'count'),
  ]
  const reads = () => spies.reduce((total, spy) => total + spy.mock.calls.length, 0)
  try {
    const response = await createCheckAvailabilityEndpoint(options).handler({
      payload,
      url,
      user: null,
    } as never)
    expect((await response.json()).slots.length).toBeGreaterThan(0)
    const lookup = reads()
    spies.forEach((spy) => spy.mockClear())
    expect((await book('10:00', id)).status).toBe(201)
    // Identical service windows share the catalog and occupancy reads.
    expect(lookup).toBeLessThanOrEqual(5)
    expect(reads()).toBeLessThanOrEqual(8)
  } finally {
    spies.forEach((spy) => spy.mockRestore())
  }
})

test('conversion binds one active hold to the exact item and rolls back on a later failure', async () => {
  const { hold, plain, resource } = await scenario('atomic conversion')
  const { token } = (await (await hold('10:00')).json()) as { token: string }
  const convert = (extra = {}) =>
    createBookingEndpoint(options).handler({
      json: () =>
        Promise.resolve({
          guest: { name: 'Test', phone: '+12025550123' },
          holdToken: token,
          resource,
          service: plain,
          startTime: at('10:00'),
          ...extra,
        }),
      payload,
      user: null,
    } as never)
  expect((await convert({ startTime: at('11:00') })).status).toBe(409)
  expect((await convert({ guestCount: 2 })).status).toBe(409)
  await expect(convert({ status: 'unknown-status' })).rejects.toBeInstanceOf(ValidationError)
  expect((await hold('10:00')).status).toBe(409)
  expect((await convert()).status).toBe(201)
  expect((await convert()).status).toBe(409)
})

test('one claim covers the shared pool in offers, holds, writes and release', async () => {
  const a = await scenario('chair A')
  const b = await scenario('chair B')
  const pool = await a.add('resources', { name: 'shared chair', active: true, quantity: 1 })
  const service = await a.service({ requiredResources: [pool] })
  const attempts = await Promise.all([a.hold('10:00', service), b.hold('10:00', service)])
  expect(attempts.map(({ status }) => status).sort()).toEqual([201, 409])
  const winner = attempts.find((r) => r.status === 201)!
  const { token } = (await winner.json()) as { token: string }
  const other = attempts[0] === winner ? b : a
  expect((await other.list(service)).some((s) => s.start === at('10:00'))).toBe(false)
  await expect(other.book('10:00', service)).rejects.toBeInstanceOf(ValidationError)
  await expect(payload.delete({ id: pool, collection: 'resources' })).rejects.toMatchObject({
    status: 400,
  })
  const response = await createReleaseSlotEndpoint(options).handler({
    json: () => Promise.resolve({ token }),
    payload,
    user: null,
  } as never)
  expect(await response.json()).toEqual({ released: 1 })
  expect((await other.book('10:00', service)).status).toBe(201)
})

test('a bundled hold converts every item together, including guest units', async () => {
  const a = await scenario('party')
  const b = await scenario('other party')
  const pool = await a.add('resources', {
    name: 'room',
    active: true,
    capacityMode: 'per-guest',
    quantity: 3,
  })
  const service = await a.service({ requiredResources: [pool] })
  const input = { guestCount: 2, resource: a.resource, service, startTime: at('14:00') }
  const held = await createHoldSlotEndpoint(options).handler({
    json: () => Promise.resolve(input),
    payload,
    user: null,
  } as never)
  expect(held.status).toBe(201)
  const { token } = (await held.json()) as { token: string }
  const another = () =>
    createHoldSlotEndpoint(options).handler({
      json: () => Promise.resolve({ ...input, resource: b.resource }),
      payload,
      user: null,
    } as never)
  expect((await another()).status).toBe(409)
  const convert = () =>
    createBookingEndpoint(options).handler({
      json: () =>
        Promise.resolve({
          ...input,
          guest: { name: 'Checkout', phone: '+12025550123' },
          holdToken: token,
        }),
      payload,
      user: null,
    } as never)
  // Catalog drift cannot silently release part of the promised allocation.
  await payload.update({ id: service, collection: 'services', data: { requiredResources: [] } })
  expect((await convert()).status).toBe(409)
  await payload.update({ id: service, collection: 'services', data: { requiredResources: [pool] } })
  expect((await convert()).status).toBe(201)
  expect((await another()).status).toBe(409)
  expect((await b.hold('14:00', service)).status).toBe(201)
})

test('a closed required pool refuses the complete hold without leaving a partial claim', async () => {
  const a = await scenario('closed room')
  const pool = await a.add('resources', { name: 'room', active: true, quantity: 1 })
  await a.schedule({ exceptions: [{ date: at('00:00') }], resource: pool })
  const service = await a.service({ requiredResources: [pool] })
  expect((await a.hold('10:00', service)).status).toBe(409)
  expect((await a.hold('10:00')).status).toBe(201)
})
