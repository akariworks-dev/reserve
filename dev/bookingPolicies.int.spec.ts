import type { Payload } from 'payload'

import config from '@payload-config'
import { createLocalReq, getPayload } from 'payload'
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'

import { createReserveApi, planSeries } from '../src/api.js'
import { policyFixture } from './helpers/policyFixture.js'

let payload: Payload
const date = '2037-01-05'
const startTime = date + 'T10:00:00.000Z'
const guest = { name: 'Guest', phone: '+12025550129' }
beforeAll(async () => {
  payload = await getPayload({ config })
})
afterEach(() => {
  policyFixture.allows = () => true
})
afterAll(async () => {
  await payload.destroy()
})

const client = (user?: { id: number | string }) =>
  createReserveApi({
    baseURL: 'https://test.invalid/api',
    fetch: async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input)
      const endpoint =
        payload.config.endpoints &&
        payload.config.endpoints.find((e) => '/api' + e.path === url.pathname)
      if (!endpoint) {
        throw Error(url.pathname)
      }
      const req = await createLocalReq(
        user ? { user: { ...user, collection: 'customers' } } : {},
        payload,
      )
      req.headers = new Headers(init?.headers)
      Object.assign(req, { url: url.href })
      req.json = () => Promise.resolve(JSON.parse(String(init?.body)))
      return endpoint.handler(req)
    },
  })
const api = client()
async function scenario() {
  const resource = (
    await payload.create({ collection: 'resources', data: { name: 'Room', quantity: 1 } })
  ).id
  const pool = (
    await payload.create({ collection: 'resources', data: { name: 'Equipment', quantity: 1 } })
  ).id
  const service = (
    await payload.create({
      collection: 'services',
      data: { name: 'Visit', duration: 60, requiredResources: [pool] },
    })
  ).id
  await payload.create({
    collection: 'schedules',
    data: {
      name: 'Mon',
      recurringSlots: [{ day: 'mon', endTime: '12:00', startTime: '09:00' }],
      resource,
      scheduleType: 'recurring',
    },
  })
  return { input: { resource, service, startTime }, pool, query: { date, resource, service } }
}
const denied = { code: 'policy_denied', policy: 'test_rule', retryable: false, status: 422 }
test('a required pool decision agrees across offers, holds, bookings and direct writes', async () => {
  const { input, pool, query } = await scenario()
  const before = (await api.slots(query)).slots
  expect(before).toHaveLength(9)
  expect(before.some((slot) => slot.start === startTime)).toBe(true)
  policyFixture.allows = ({ allocations }) =>
    !allocations.some((line) => line.resource === String(pool) && line.startTime === startTime)
  for (const list of [api.slots, api.availability]) {
    const offered = await list(query)
    expect(offered.slots).toEqual(before.filter((slot) => slot.start !== startTime))
  }
  await expect(api.hold(input)).rejects.toMatchObject(denied)
  await expect(api.book({ ...input, guest })).rejects.toMatchObject(denied)
  await expect(
    payload.create({ collection: 'reservations', data: { ...input, guest } }),
  ).rejects.toMatchObject({ status: 422 })
  policyFixture.allows = () => false
  expect(await api.availability(query)).toEqual({ reason: 'policy_denied', slots: [] })
  expect(
    (
      await payload.count({
        collection: 'reservations',
        where: { resource: { equals: input.resource } },
      })
    ).totalDocs,
  ).toBe(0)
})
test('a rejected conversion preserves the token and a rejected move leaves the prior plan intact', async () => {
  const { input } = await scenario()
  const { token } = await api.hold(input)
  const command = { ...input, guest, holdToken: token }
  policyFixture.allows = () => false
  await expect(api.book(command)).rejects.toMatchObject(denied)
  policyFixture.allows = () => true
  const booked = await api.book(command)
  policyFixture.allows = () => false
  await expect(
    payload.update({
      id: booked.id,
      collection: 'reservations',
      data: { startTime: date + 'T11:00:00Z' },
    }),
  ).rejects.toMatchObject({ status: 422 })
  const saved = await payload.update({
    id: booked.id,
    collection: 'reservations',
    data: { notes: 'metadata' },
  })
  expect(saved.startTime).toBe(startTime)
})
test('a rule can veto a later allocation without creating a partial series', async () => {
  const { input } = await scenario()
  const series = planSeries({
    ...input,
    count: 2,
    durationMinutes: 60,
    everyDays: 7,
    first: { date, time: '10:00' },
    timeZone: 'UTC',
  })
  policyFixture.allows = ({ allocations }) =>
    !allocations.some((row) => row.startTime.startsWith('2037-01-12'))
  await expect(api.hold(series)).rejects.toMatchObject(denied)
  await expect(api.book({ ...series, guest })).rejects.toMatchObject(denied)
  expect(await api.hold(input)).toHaveProperty('token')
})
test('a faulty policy fails closed without disclosing the exception', async () => {
  const { input, query } = await scenario()
  policyFixture.allows = () => {
    throw new Error('private details')
  }
  for (const result of [
    () => api.hold(input),
    () => api.book({ ...input, guest }),
    () => api.slots(query),
  ]) {
    await expect(result()).rejects.toMatchObject({
      body: { error: 'policy_unavailable', retryable: false },
      status: 503,
    })
  }
  policyFixture.allows = () => true
  expect(await api.hold(input)).toHaveProperty('token')
})

test('denial rolls back a command key and a committed receipt survives a policy change', async () => {
  const customer = await payload.create({
    collection: 'customers',
    data: {
      email: 'policy@example.com',
      firstName: 'Policy',
      lastName: 'Test',
      password: 'test1234',
    },
  })
  const authenticated = client(customer)
  const { input } = await scenario()
  const submit = () => authenticated.bookOnce('policy-checkout', input)
  policyFixture.allows = () => false
  await expect(submit()).rejects.toMatchObject(denied)
  policyFixture.allows = () => true
  const receipt = await submit()
  policyFixture.allows = () => false
  expect(await submit()).toEqual(receipt)
})
