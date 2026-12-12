import { expect, test } from '@playwright/test'

import { createReserveApi } from '../src/api.js'

test('headless checkout uses live offer, hold, release and booking routes', async ({
  baseURL,
  request,
}) => {
  const api = createReserveApi({ baseURL: baseURL + '/api' })
  expect(await api.capabilities()).toMatchObject({
    apiVersion: 1,
    bookingCommands: true,
    holds: { multiStage: true, ttlMinutes: 10 },
    reservationsSlug: 'reservations',
    reservationVersioning: 'optional',
  })
  async function lookup(slug: string, name: string) {
    const response = await request.get('/api/' + slug, {
      params: { depth: 0, 'where[name][equals]': name },
    })
    expect(response.ok()).toBe(true)
    return (await response.json()).docs[0].id as number | string
  }
  const resource = await lookup('resources', 'Main Studio')
  const service = await lookup('services', 'Studio Tour')
  const date = new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10)
  const query = { date, resource, service }
  const { slots } = await api.slots(query)
  expect(slots.length).toBeGreaterThan(0)
  expect((await api.availability(query)).slots).toEqual(slots)
  const input = { resource, service, startTime: slots[0].start }
  const hold = await api.hold(input)
  expect((await api.slots(query)).slots).not.toContainEqual(slots[0])
  expect(await api.release(hold.token)).toEqual({ released: 1 })
  const { token } = await api.hold(input)
  const result = await api.book({
    ...input,
    guest: { name: 'Example', phone: '+12025550123' },
    holdToken: token,
  })
  expect(result.endTime).toEqual(slots[0].end)
  expect(result).not.toHaveProperty('cancellationToken')
  expect(await api.release(token)).toEqual({ released: 0 })
  expect((await api.slots(query)).slots).not.toContainEqual(slots[0])
  await expect(api.effectiveTimezone()).rejects.toMatchObject({ status: 401 })
})

test('authenticated HTTP checkout recovers the original receipt and isolates customers', async ({
  baseURL,
  request,
}) => {
  const base = baseURL + '/api'
  const lookup = async (slug: string, name: string) => {
    const response = await request.get('/api/' + slug, {
      params: { depth: 0, 'where[name][equals]': name },
    })
    expect(response.ok()).toBe(true)
    return (await response.json()).docs[0].id as number | string
  }
  const resource = await lookup('resources', 'Main Studio')
  const service = await lookup('services', 'Studio Tour')
  const date = new Date(Date.now() + 21 * 86400000).toISOString().slice(0, 10)
  const publicApi = createReserveApi({ baseURL: base })
  const { slots } = await publicApi.slots({ date, resource, service })
  const input = { resource, service, startTime: slots[0].start }
  const key = 'checkout-http'
  await expect(publicApi.bookOnce(key, input)).rejects.toMatchObject({ status: 403 })
  async function login(email: string) {
    const response = await request.post('/api/customers/login', {
      data: { email, password: 'customer123' },
    })
    expect(response.ok()).toBe(true)
    const { token } = (await response.json()) as { token: string }
    return createReserveApi({
      baseURL: base,
      fetch: (url, init) => {
        const headers = new Headers(init?.headers)
        headers.set('Authorization', 'JWT ' + token)
        return fetch(url, { ...init, headers })
      },
    })
  }
  const customer = await login('jane@example.com')
  const receipt = await customer.bookOnce(key, input)
  expect(await customer.bookOnce(key, input)).toEqual(receipt)
  expect(Object.keys(receipt).sort()).toEqual(['endTime', 'id', 'revision', 'startTime', 'status'])
  expect(receipt.revision).toBe(1)
  const updated = await customer.update(receipt.id, 1, { notes: 'early arrival', revision: 777 })
  expect(updated.revision).toBe(2)
  await expect(customer.update(receipt.id, 1, { notes: 'stale form' })).rejects.toMatchObject({
    status: 409,
  })
  await expect(customer.cancel({ reservationId: receipt.id, revision: 1 })).rejects.toMatchObject({
    status: 409,
  })
  expect(await customer.bookOnce(key, input)).toEqual(receipt)
  expect((await request.get('/api/reservation-outbox')).status()).toBe(403)
  const alternative = { ...input, startTime: slots.at(-1)!.start }
  await expect(customer.bookOnce(key, alternative)).rejects.toMatchObject({
    message: 'idempotency_conflict',
    retryable: false,
    status: 409,
  })
  const other = await login('john@example.com')
  expect((await other.bookOnce(key, alternative)).id).not.toEqual(receipt.id)
  const ledger = await request.get('/api/reservation-commands')
  expect(ledger.status()).toBe(403)
})
