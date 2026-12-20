import assert from 'node:assert/strict'
import test from 'node:test'
import { capacityProfile, exceedsCapacity } from '../engine/dist/domain/capacity.js'

test('reusing occupancy agrees with rebuilding the combined profile for each proposal', () => {
  const row = (start, end, units) => ({
    blockedStart: new Date(start), blockedEnd: new Date(end), units,
  })
  // Include an overloaded gap, coincident edges and unequal demand.
  const occupied = [row(0, 3, 1), row(2, 4, 2), row(4, 5, 6), row(6, 8, 1)]
  const profile = capacityProfile(occupied)
  const windows = []
  for (let start = 0; start < 9; start++) {
    for (let end = start + 1; end <= 9; end++) windows.push(row(start, end, 1 + start % 3))
  }
  for (const a of windows) {
    for (const b of windows) {
      const proposed = [a, b, row(8, 9, 1)]
      const combined = capacityProfile([...occupied, ...proposed])
      const peak = Math.max(...proposed.map(line => combined(line.blockedStart, line.blockedEnd)))
      assert.equal(exceedsCapacity(proposed, peak, profile), false)
      assert.equal(exceedsCapacity(proposed, peak - 1, profile), true)
    }
  }
})
