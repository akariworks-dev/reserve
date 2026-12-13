import assert from 'node:assert/strict'
import { createReserve } from '@reserve/engine'
import { memoryStorage } from '@reserve/testing'
import { catalog, clock, query, stage } from './fixtures.js'

const store = memoryStorage(catalog(100))
const { availability } = createReserve({ storage: () => store, clock }).forRequest({
  scope: 'clinic',
  principal: 'customer',
})
const resources = (count) => ({ anyOf: Array.from({ length: count }, (_, n) => 'staff' + n) })
const range = { from: query.range.from, to: '2032-02-04' }
const search = (projection, notBefore) =>
  availability.search({
    ...query,
    resources: resources(100),
    range,
    projection,
    notBefore,
  })
const plan = () =>
  availability.findPlans({
    range,
    limit: 5,
    steps: [
      { id: 'one', serviceId: 'visit', resources: resources(20) },
      { id: 'two', serviceId: 'other', resources: resources(20), maxGapMinutes: 30 },
    ],
  })
for (const [name, run, count, first] of [
  ['first', () => search('first'), 1, stage.startTime],
  ['late-first', () => search('first', '2032-02-03T15:00:00.000Z'), 1, '2032-02-03T15:00:00.000Z'],
  ['summary', () => search('summary'), 30, stage.startTime],
  ['two-step', plan, 5, stage.startTime],
]) {
  const times = []
  for (let i = 0; i < 13; i++) {
    const start = performance.now()
    const result = await run()
    if (i >= 2) times.push(performance.now() - start)
    assert.equal(result.length, count)
    assert.equal(result[0].startTime ?? result[0].firstAvailableAt, first)
  }
  times.sort((a, b) => a - b)
  console.log(name, 'median ms', times[5].toFixed(2))
}
