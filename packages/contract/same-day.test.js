import test from 'node:test'
import assert from 'node:assert/strict'
import { bufferedSlot, checkWave, extendedScenarios, scenarios, timeOrder } from './same-day.mjs'
import { summarizeWrites } from './write-summary.mjs'

test('one employee has at most one accepted claim per requested slot and matching occupancy', () => {
  const shape = { clients: 3, slots: 2, minutes: 5 }
  const attempts = [{ slot: 0, id: 'a' }, { slot: 1, id: 'b' }, { slot: 0 }]
  const rows = [{ low: '0', high: '300000', claim: 'a' }, { low: '300000', high: '600000', claim: 'b' }]
  checkWave(shape, 0, attempts, rows)
  assert.throws(() => checkWave(shape, 0, attempts, rows.slice(0, 1)))
  assert.throws(() => checkWave(shape, 0, attempts, [rows[0], { ...rows[1], low: 299999 }]))
  assert.throws(() => checkWave(shape, 0, attempts, [rows[0], { ...rows[1], claim: 'c' }]))
  assert.throws(() => checkWave(shape, 0, [...attempts.slice(0, 2), { slot: 0, id: 'c' }], rows))
})

test('same-day summary counts conflicts separately and uses raw latencies across waves', () => {
  const rows = [{ experiment: 'same-day', repeats: 2 }]
  for (const pass of [1, 2]) {
    for (const [limit, locking, combineReads] of [[32, 'resource', false], [64, 'resource', false],
      [64, 'resource-day', false], [64, 'resource-day', true]]) {
      for (const scenario of scenarios) {
        const attempts = Array.from({ length: scenario.clients }, (_, i) => ({
          id: i < scenario.slots ? String(i) : undefined, total: i + (pass - 1) * 100,
          lock: 2, held: 4, checkout: 1,
        }))
        rows.push({ pass, ...scenario, limit, locking, combineReads, attempts, elapsed: 200 })
      }
    }
  }
  const read = () => summarizeWrites(rows.map(row => JSON.stringify(row)).join('\n'))
  const summary = read()
  const race = summary.find(row => row.slots === 1)
  assert.equal(race.accepted.n, 2)
  assert.equal(race.taken.n, 198)
  assert.equal(race.p95, 189)
  assert.equal(summary.find(row => row.clients === 96).taken, null)
  rows.pop()
  assert.throws(read, /Missing pass/)
})

test('time pilot balances every position and every ordered pair across six passes', () => {
  const orders = Array.from({ length: 6 }, (_, index) => timeOrder(index + 1).map(v => JSON.stringify(v)))
  const pairs = new Set()
  for (const order of orders) {
    assert.equal(new Set(order).size, 6)
    for (let i = 1; i < order.length; i++) pairs.add(order[i - 1] + order[i])
  }
  for (let i = 0; i < 6; i++) assert.equal(new Set(orders.map(order => order[i])).size, 6)
  assert.equal(pairs.size, 30)
})

test('buffered visits fill the day including cleanup and six clients contend for each slot', () => {
  const shape = extendedScenarios.find(s => s.buffered && s.clients === 96)
  const attempts = Array.from({ length: 96 }, (_, i) => ({ slot: i % 16, id: i < 16 ? 'id-' + i : undefined }))
  let cursor = 0
  const rows = Array.from({ length: 16 }, (_, i) => {
    const { offset, duration, bufferTimeAfter } = bufferedSlot(i)
    assert.equal(cursor, offset)
    assert.equal(attempts.filter(a => a.slot === i).length, 6)
    cursor += duration + bufferTimeAfter
    return { low: offset * 60000, high: cursor * 60000, claim: 'id-' + i }
  })
  assert.equal(cursor, 480)
  checkWave(shape, 0, attempts, rows)
  rows[0].high -= 300000
  assert.throws(() => checkWave(shape, 0, attempts, rows))
})

test('extended summaries compare equal pool sizes and reject a missing or duplicated block', () => {
  const header = { experiment: 'resource-time-32', blocks: 4, repeats: 2 }
  const rows = []
  for (const pass of [1, 2]) for (const block of [1, 2, 3, 4]) {
    for (const locking of ['resource', 'resource-time']) for (const scenario of extendedScenarios) {
      const attempts = Array.from({ length: scenario.clients }, (_, i) => ({
        id: i < scenario.slots ? String(i) : undefined, total: block, lock: 1, checkout: 0, held: 1,
      }))
      rows.push({ pass, block, ...scenario, attempts, locking, limit: 32, combineReads: false, elapsed: pass * 10 + block })
    }
  }
  const read = () => summarizeWrites([header, ...rows].map(row => JSON.stringify(row)).join('\n'))
  const summary = read()
  assert.equal(summary.length, 8)
  const race = summary.find(r => r.buffered && r.clients === 96)
  assert.equal(race.accepted.n, 128)
  assert.equal(race.taken.n, 640)
  assert.deepEqual(race.elapsedByPass, [11, 12, 13, 14, 21, 22, 23, 24])
  rows.at(-1).block = 3
  assert.throws(read, /Invalid pass/)
  rows.pop()
  assert.throws(read, /Missing pass/)
})
