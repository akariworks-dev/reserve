import { expect, test, vi } from 'vitest'

import { createReserveApi, ReserveApiError } from '../src/api.js'
import { capacityProfile } from '../src/domain/capacity.js'
import { payloadReserve } from '../src/plugin.js'
import { retryOnWriteConflict } from '../src/utilities/retryOnWriteConflict.js'

test('the plugin leaves host admin components alone', () => {
  const config = payloadReserve()({
    collections: [{ slug: 'users', auth: true, fields: [] }],
  } as never)
  expect(config.admin).toBeUndefined()
  for (const collection of config.collections ?? []) {
    expect(collection.admin?.components).toBeUndefined()
  }
})

test('an adapter can supply its transport and abort signal', async () => {
  const send = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ slots: [] }))
  const api = createReserveApi({ baseURL: 'https://example.test/custom/', fetch: send })
  const { signal } = new AbortController()
  await api.availability(
    { date: '2035-01-08', resource: 'a&b', resources: [2, 3], service: 4 },
    signal,
  )
  const [url, init] = send.mock.calls[0]
  expect(url).toBe(
    'https://example.test/custom/reserve/availability?date=2035-01-08&resource=a%26b&resources=2%2C3&service=4',
  )
  expect(init?.signal).toBe(signal)
})

test('adapter writes surface structured errors without replaying the request', async () => {
  const body = {
    errors: [{ data: { errors: [{ message: 'Window is closed' }] } }],
    retryable: true,
  }
  const send = vi.fn<typeof fetch>().mockResolvedValue(Response.json(body, { status: 409 }))
  const result = createReserveApi({ fetch: send }).hold({
    resource: 1,
    service: 2,
    startTime: '2035-01-08T10:00:00Z',
  })
  await expect(result).rejects.toBeInstanceOf(ReserveApiError)
  await expect(result).rejects.toMatchObject({
    body,
    message: 'Window is closed',
    retryable: true,
    status: 409,
  })
  expect(send).toHaveBeenCalledTimes(1)
})

test('compiled occupancy agrees with a discrete half-open reference model', () => {
  const intervals = Array.from({ length: 37 }, (_, i) => {
    const start = (i * 13) % 29
    return {
      blockedEnd: new Date(start + (i % 7)),
      blockedStart: new Date(start),
      units: (i % 3) + 1,
    }
  })
  const peak = capacityProfile(intervals)
  const counts = Array.from({ length: 40 }, (_, t) =>
    intervals.reduce(
      (total, x) => total + (+x.blockedStart <= t && t < +x.blockedEnd ? x.units : 0),
      0,
    ),
  )
  for (let i = 0; i < 40; i++) {
    for (let j = i; j <= 40; j++) {
      expect(peak(new Date(i), new Date(j))).toBe(Math.max(0, ...counts.slice(i, j)))
    }
  }
})

test('a failed SQLite command releases the queue and nested writes cannot deadlock', async () => {
  const db = { name: 'sqlite' }
  const nested = () => retryOnWriteConflict(() => Promise.resolve(1), { db })
  const first = retryOnWriteConflict(nested, { db })
  const second = nested()
  await expect(first).rejects.toThrow('Nested SQLite writes')
  await expect(second).resolves.toBe(1)
})

test('private command storage and hold pools are opt-in schema changes', () => {
  const base = () => ({ collections: [{ slug: 'users', auth: true, fields: [] }] }) as never
  const legacy = payloadReserve({ slotHolds: { enabled: true } })(base())
  expect(legacy.collections?.some((c) => c.slug === 'reservation-commands')).toBe(false)
  expect(
    legacy.collections
      ?.find((c) => c.slug === 'reservation-holds')
      ?.fields.some((f) => 'name' in f && f.name === 'items'),
  ).toBe(false)
  expect(legacy.endpoints && legacy.endpoints.some((e) => e.path === '/reserve/v2/book')).toBe(
    false,
  )
  const enabled = payloadReserve({
    bookingCommands: { slug: 'shop-commands', authorize: () => null },
    slotHolds: { enabled: true, includeRequiredResources: true },
  })(base())
  const commands = enabled.collections?.find((c) => c.slug === 'shop-commands')
  expect(commands?.admin?.hidden).toBe(true)
  expect(commands?.graphQL).toBe(false)
  expect(commands?.fields).toContainEqual(
    expect.objectContaining({ name: 'keyDigest', unique: true }),
  )
  expect(enabled.collections?.find((c) => c.slug === 'reservation-holds')?.fields).toContainEqual(
    expect.objectContaining({ name: 'items', type: 'array' }),
  )
  expect(enabled.endpoints && enabled.endpoints.some((e) => e.path === '/reserve/v2/book')).toBe(
    true,
  )
  expect(() =>
    payloadReserve({ bookingCommands: { slug: 'reservations', authorize: () => null } })(base()),
  ).toThrow('distinct collection slug')
})

test('bookOnce keeps the idempotency key separate from the reservation data', async () => {
  const send = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ id: 'a' }))
  const input = { resource: 1, service: 2, startTime: '2035-02-05T10:00:00Z' }
  await createReserveApi({ fetch: send }).bookOnce('checkout-order', input)
  const [url, init] = send.mock.calls[0]
  expect(url).toBe('/api/reserve/v2/book')
  expect(init?.body).toBe(JSON.stringify(input))
  expect(new Headers(init?.headers).get('Idempotency-Key')).toBe('checkout-order')
})
