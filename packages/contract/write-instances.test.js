import test from 'node:test'
import assert from 'node:assert/strict'
import { partition } from './write-instances.mjs'
import { extendedScenarios } from './same-day.mjs'
import { summarizeWrites } from './write-summary.mjs'

test('all four processes contend for every repeated slot and load is evenly distributed', () => {
  for (const shape of extendedScenarios) {
    const groups = partition(shape, 4)
    assert.equal(groups.length, 4)
    assert.deepEqual(groups.flat().sort((a, b) => a - b), Array.from({ length: shape.clients }, (_, i) => i))
    for (const group of groups) {
      assert.equal(group.length, shape.clients / 4)
      if (shape.clients > shape.slots) assert.equal(new Set(group.map(i => i % shape.slots)).size, shape.slots)
    }
  }
})

test('pool comparisons keep one and four processes separate with a fixed global limit', () => {
  const rows = [{ experiment: 'instances', repeats: 1, blocks: 2 }]
  for (const [instances, locking] of [[1, 'resource-time'], [4, 'resource-time'], [4, 'resource'], [4, 'mixed']]) {
    for (const shape of extendedScenarios) for (const block of [1, 2]) {
      const attempts = Array.from({ length: shape.clients }, (_, i) => ({
        id: i < shape.slots ? String(i) : undefined, held: 1, checkout: 0, lock: 1, total: instances,
      }))
      rows.push({ pass: 1, block, ...shape, limit: 32, instances, locking, combineReads: false, elapsed: 10, attempts })
    }
  }
  const read = () => summarizeWrites(rows.map(row => JSON.stringify(row)).join('\n'))
  const summary = read()
  assert.equal(summary.length, 16)
  assert(summary.every(row => row.instances === row.total && row.n === row.clients * 2))
  rows.pop()
  assert.throws(read, /Missing pass/)
})
