import { expect, test } from 'vitest'

import type { ReservationStage } from '../src/contracts.js'
import type { ServiceRule } from '../src/domain/reservationPlan.js'

import { InvalidPlan, planReservation } from '../src/domain/reservationPlan.js'

const policy = { maxFlexibleDuration: 1440, timezone: 'Europe/Warsaw' }
const catalog = new Map<string, ServiceRule>([
  ['day', { duration: 0, durationType: 'full-day', requiredResources: ['kit'] }],
  ['rental', { duration: 15, durationType: 'flexible', requiredResources: ['locker'] }],
  ['visit', { duration: 60, durationType: 'fixed', requiredResources: [2, '2', 'room'] }],
])
const visit = {
  guestCount: 3,
  resource: 'guide',
  service: 'visit',
  startTime: '2035-02-01T10:00:00Z',
}

test('a shared stage claims a pool once regardless of order, offset or ID representation', () => {
  const assistant = { ...visit, resource: 'assistant' }
  const pool = { ...visit, resource: '2', startTime: '2035-02-01T11:00:00+01:00' }
  for (const items of [[assistant, pool], [pool, assistant], [visit, assistant], [assistant]]) {
    const { lines } = planReservation(visit, items, catalog, policy)
    expect(lines.map((item) => String(item.resource)).sort()).toEqual([
      '2',
      'assistant',
      'guide',
      'room',
    ])
    expect(
      lines.every((item) => item.guestCount === 3 && item.endTime === '2035-02-01T11:00:00.000Z'),
    ).toBe(true)
    // Reading all materialized rows back as inputs never duplicates a claim.
    expect(planReservation(visit, lines, catalog, policy).lines).toEqual(lines)
  }
})

test('incompatible guest counts, services and duplicate instants cannot shadow a resource', () => {
  const chair = { ...visit, resource: 2 }
  for (const items of [
    [{ ...chair, guestCount: 1 }],
    [{ ...chair, service: 'day' }],
    [{ ...visit, service: 'day' }],
    [chair, { ...chair, resource: '2', startTime: '2035-02-01T12:00:00+02:00' }],
  ]) {
    expect(() => planReservation(visit, items, catalog, policy)).toThrow(InvalidPlan)
  }
})

test('required resources follow each stage across disjoint windows and idle gaps', () => {
  for (let count = 1; count <= 12; count++) {
    const stages: ReservationStage[] = Array.from({ length: count }, (_, i) => ({
      ...visit,
      startTime: new Date(Date.parse(visit.startTime) + i * 7_200_000).toISOString(),
    }))
    const forward = planReservation(stages[0], stages, catalog, policy)
    const reverse = planReservation(stages[0], [...stages].reverse(), catalog, policy)
    for (const { endTime, lines, startTime } of [forward, reverse]) {
      expect(lines).toHaveLength(count * 3)
      expect(startTime).toEqual(stages[0].startTime)
      expect(Date.parse(endTime)).toEqual(Date.parse(stages[count - 1].startTime) + 3_600_000)
      for (const stage of stages) {
        const window = lines.filter((item) => item.startTime === stage.startTime)
        expect(window.map((item) => String(item.resource)).sort()).toEqual(['2', 'guide', 'room'])
        expect(
          window.every(
            (item) => Date.parse(item.endTime) - Date.parse(item.startTime) === 3_600_000,
          ),
        ).toBe(true)
      }
    }
  }
})

test('a full-day pool ends on the local DST boundary while the flexible stage keeps its own end', () => {
  const day = { resource: 'hall', service: 'day', startTime: '2026-03-28T23:00:00Z' }
  const rental = {
    endTime: '2026-03-29T04:30:00Z',
    resource: 'bike',
    service: 'rental',
    startTime: '2026-03-29T01:00:00Z',
  }
  const { endTime, lines } = planReservation(day, [rental], catalog, policy)
  expect(endTime).toBe('2026-03-29T21:59:59.999Z')
  expect(lines.find((i) => i.resource === 'kit')?.endTime).toBe(endTime)
  expect(lines.find((i) => i.resource === 'locker')?.endTime).toBe('2026-03-29T04:30:00.000Z')
})
