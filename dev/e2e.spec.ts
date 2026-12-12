import { expect, test } from '@playwright/test'

import { createReserveApi } from '../src/api.js'

test('headless checkout uses live offer, hold, release and booking routes', async ({
  baseURL,
  request,
}) => {
  const api = createReserveApi({ baseURL: baseURL + '/api' })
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
