import { expect, test, vi } from 'vitest'

import {
  createOfferSource,
  createReserveApi,
  type OfferResponse,
  ReserveProtocolError,
} from '../src/api.js'
import {
  bookingWindow,
  deniedBy,
  PolicyFailure,
  preparePolicies,
} from '../src/domain/bookingPolicies.js'
import { payloadReserve } from '../src/plugin.js'

const query = { date: '2037-01-05', resource: 1, service: 2 }
const slot = { end: '2037-01-05T11:00:00Z', start: '2037-01-05T10:00:00Z' }
const allocations = [
  { endTime: slot.end, guestCount: 2, resource: 1, service: 'visit', startTime: slot.start },
]

test('the adapter discovers a minimal installation and a custom reservation slug', async () => {
  const config = payloadReserve({ slugs: { reservations: 'visits' } })({ collections: [] } as never)
  const route = config.endpoints && config.endpoints.find((e) => e.path === '/reserve/capabilities')
  if (!route) {
    throw Error('Missing capabilities route')
  }
  const api = createReserveApi({ fetch: async () => route.handler({} as never) })
  expect(await api.capabilities()).toEqual({
    apiVersion: 1,
    bookingCommands: false,
    holds: false,
    maxPublicItems: 10,
    reservationsSlug: 'visits',
    reservationVersioning: false,
  })
})
test('unsupported and incomplete capabilities are rejected before checkout', async () => {
  for (const data of [
    null,
    { apiVersion: 1 },
    {
      apiVersion: 2,
      bookingCommands: false,
      holds: false,
      maxPublicItems: 10,
      reservationsSlug: 'visits',
      reservationVersioning: false,
    },
  ]) {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json(data))
    await expect(createReserveApi({ fetch }).capabilities()).rejects.toBeInstanceOf(
      ReserveProtocolError,
    )
    expect(fetch).toHaveBeenCalledOnce()
  }
})

test('the latest read wins even if a transport ignores abort', async () => {
  let resolve!: (value: OfferResponse) => void
  const slow = new Promise<OfferResponse>((done) => {
    resolve = done
  })
  const read = vi
    .fn<ReturnType<typeof createReserveApi>['availability']>()
    .mockReturnValueOnce(slow)
    .mockResolvedValueOnce({ slots: [slot] })
  const source = createOfferSource({ availability: read }, (offer, q) => ({
    label: q.resource,
    time: offer.start,
  }))
  const events: string[] = []
  const stop = source.subscribe(() => events.push(source.getSnapshot().status))
  const pending = source.load(query)
  const other = { ...query, resource: 3 }
  const winning = source.load(other)
  other.resource = 99
  await winning
  expect(read.mock.calls[0][1]?.aborted).toBe(true)
  const result = source.getSnapshot()
  expect(result).toMatchObject({ events: [{ label: 3, time: slot.start }], status: 'ready' })
  resolve({ slots: [] })
  await pending
  expect(source.getSnapshot()).toBe(result)
  stop()
  source.clear()
  expect(source.getSnapshot()).toEqual({ status: 'idle' })
  expect(events).toEqual(['loading', 'loading', 'ready'])
})
test('a late transport failure is ignored after clear, while current errors and empty reasons are observable', async () => {
  const err = new Error('offline')
  const read = vi
    .fn()
    .mockRejectedValueOnce(err)
    .mockRejectedValueOnce(err)
    .mockResolvedValueOnce({ reason: 'policy_denied', slots: [] })
  const source = createOfferSource({ availability: read }, (item) => item)
  const pending = source.load(query)
  source.clear()
  await pending
  expect(source.getSnapshot()).toEqual({ status: 'idle' })
  await source.load(query)
  expect(source.getSnapshot()).toEqual({ error: err, status: 'error' })
  await source.load(query)
  expect(source.getSnapshot()).toEqual({ events: [], reason: 'policy_denied', status: 'ready' })
})

test('time boundaries are inclusive for every allocation', () => {
  const rule = bookingWindow({ maximumAdvanceMinutes: 120, minimumNoticeMinutes: 60 })
  const decision = (minutes: number) =>
    deniedBy([rule], allocations, 'Europe/Warsaw', Date.parse(slot.start) - minutes * 60000)
  expect(decision(59)).toBe('booking_window')
  expect(decision(60)).toBeUndefined()
  expect(decision(120)).toBeUndefined()
  expect(decision(121)).toBe('booking_window')
  expect(() => bookingWindow({ maximumAdvanceMinutes: 30, minimumNoticeMinutes: 60 })).toThrow()
  expect(() => preparePolicies([rule, rule])).toThrow()
  expect(() => preparePolicies([{ ...rule, code: 'bad code' }])).toThrow()
})
test('host filters receive frozen normalized data and cannot mutate the underlying booking', () => {
  const allows = vi.fn(() => true)
  expect(
    deniedBy(
      [
        {
          allows: (ctx) => {
            expect(Object.isFrozen(ctx)).toBe(true)
            expect(Object.isFrozen(ctx.allocations)).toBe(true)
            expect(Object.isFrozen(ctx.allocations[0])).toBe(true)
            expect(ctx.allocations[0].resource).toBe('1')
            return false
          },
          code: 'limit',
        },
        { allows, code: 'next' },
      ],
      allocations,
      'UTC',
      0,
    ),
  ).toEqual('limit')
  expect(allows).not.toHaveBeenCalled()
  expect(allocations[0].resource).toBe(1)
  for (const value of [undefined, Promise.resolve(false), Promise.reject(new Error('later'))]) {
    expect(() =>
      deniedBy([{ allows: () => value as never, code: 'fault' }], allocations, 'UTC', 0),
    ).toThrow(PolicyFailure)
  }
})
