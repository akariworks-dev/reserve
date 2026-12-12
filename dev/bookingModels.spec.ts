import { expect, test, vi } from 'vitest'

import { createReserveApi, planRental, planSeries, planStay } from '../src/api.js'
import { createReserveTelemetry, measure } from '../src/integrations/telemetry.js'

const base = { guestCount: 3, resource: 1, service: 2, timeZone: 'Europe/Warsaw' }
test('calendar nights and elapsed rentals differ across DST', () => {
  const night = planStay({
    ...base,
    arrival: { date: '2030-03-30', time: '15:00' },
    departure: { date: '2030-03-31', time: '15:00' },
  })
  const rental = planRental({ ...base, durationMinutes: 1440, start: new Date(night.startTime) })
  expect(Date.parse(rental.endTime!) - Date.parse(night.endTime!)).toBe(3600000)
  expect(night.guestCount).toBe(3)
  expect(() =>
    planStay({
      ...base,
      arrival: { date: '2030-03-31', time: '02:30' },
      departure: { date: '2030-04-02', time: '10:00' },
    }),
  ).toThrow('does not exist')
})
test('classes retain their local start across DST', () => {
  const plan = planSeries({
    ...base,
    count: 2,
    durationMinutes: 60,
    everyDays: 7,
    first: { date: '2030-03-24', time: '09:00' },
  })
  expect(plan.items?.map((i) => i.startTime)).toEqual([
    '2030-03-24T08:00:00.000Z',
    '2030-03-31T07:00:00.000Z',
  ])
  expect(() =>
    planSeries({
      ...base,
      count: 3,
      durationMinutes: 45,
      everyDays: 1,
      first: { date: '2030-02-31', time: '09:00' },
    }),
  ).toThrow()
})
test('assignment skips occupied candidates, deduplicates IDs and stops on ambiguous responses', async () => {
  const input = { service: 1, startTime: '2037-01-05T10:00:00Z' }
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ error: 'slot_taken' }, { status: 409 }))
    .mockResolvedValueOnce(
      Response.json({ expiresAt: '2037-01-05T09:10:00Z', token: 'example' }, { status: 201 }),
    )
    .mockResolvedValueOnce(
      Response.json({ error: 'calendar_unavailable', retryable: true }, { status: 503 }),
    )
  const api = createReserveApi({ fetch: send })
  expect(await api.holdFirstAvailable([1, '1', 2, 3], input)).toMatchObject({
    plan: { ...input, resource: 2 },
    token: 'example',
  })
  await expect(api.holdFirstAvailable([1, 2], input)).rejects.toMatchObject({ status: 503 })
  expect(send).toHaveBeenCalledTimes(3)
})
test('telemetry emits bounded route and outcome labels and closes spans', () => {
  const add = vi.fn(),
    record = vi.fn()
  const span = { end: vi.fn(), setAttribute: vi.fn(), setStatus: vi.fn() }
  const observer = createReserveTelemetry({
    meter: { createCounter: () => ({ add }), createHistogram: () => ({ record }) },
    tracer: { startSpan: () => span },
  })
  measure(observer, 'dispatch')(200, { dead: 1, delivered: 2, lost: 0, retried: 0 })
  measure(observer, '/reserve/book')(503)
  expect(add).toHaveBeenCalledWith(1, { outcome: 'dead' })
  expect(record).toHaveBeenCalledWith(expect.any(Number), {
    operation: '/reserve/book',
    status: '503',
  })
  expect(span.setStatus).toHaveBeenCalledOnce()
  expect(span.end).toHaveBeenCalledTimes(2)
})
