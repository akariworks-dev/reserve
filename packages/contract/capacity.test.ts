import assert from 'node:assert/strict'
import test from 'node:test'
import { capacityProfile, exceedsCapacity } from '../engine/dist/domain/capacity.js'

test('reusing occupancy agrees with rebuilding the combined profile for each proposal', () => {
  const row = (start: number, end: number, units: number) => ({
    blockedStart: start, blockedEnd: end, units,
  })
  // Include an overloaded gap, coincident edges and unequal demand.
  const occupied = [row(0, 3, 1), row(2, 4, 2), row(4, 5, 6), row(6, 8, 1)]
  const profile = capacityProfile(occupied)
  const windows: ReturnType<typeof row>[] = []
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

test('millisecond profiles agree with direct occupancy across a long stay and touching blocks', () => {
  const day = 86400000
  const from = Date.parse('2032-01-05')
  const rows = [
    { blockedStart: from - day, blockedEnd: from + 21 * day, units: 2 },
    ...Array.from({ length: 42 }, (_, i) => ({
      blockedStart: from + i * day / 2, blockedEnd: from + (i + 1) * day / 2, units: 1 + i % 3,
    })),
  ]
  const peak = capacityProfile(rows)
  for (let i = 0; i <= 42; i++) {
    const boundary = from + i * day / 2
    for (const time of [boundary - 1, boundary, boundary + 1]) {
      const expected = rows.reduce((sum, row) =>
        sum + (row.blockedStart <= time && time < row.blockedEnd ? row.units : 0), 0)
      assert.equal(peak(time, time + 1), expected)
    }
  }
  assert.equal(peak(from - day, from + 22 * day), 5)
})

test('custom storage timestamps keep Date clipping at fractional and invalid edges', () => {
  const peak = capacityProfile([
    { blockedStart: -1.9, blockedEnd: 1.9, units: 1 },
    { blockedStart: 0, blockedEnd: 8_640_000_000_000_001, units: 2 },
  ])
  assert.equal(peak(-2, -1), 0)
  assert.equal(peak(-1, 1), 1)
  assert.equal(peak(1, 2), 0)
})

test('repeated peak queries respect partial blocks, gaps and exclusive ends', () => {
  const rows = Array.from({ length: 517 }, (_, i) => ({
    blockedStart: i * 2, blockedEnd: i * 2 + 1, units: 1 + (i * 43) % 97,
  }))
  const peak = capacityProfile(rows)
  // Exercise both the initial scan and subsequent indexed queries.
  for (let i = 0; i < 4; i++) assert.equal(peak(-1, 2000), 97)
  for (let start = -1; start < 1035; start += 7) {
    for (const width of [1, 31, 32, 63, 64, 65, 96, 193, 1024]) {
      const end = start + width
      const expected = rows.reduce((max, row) =>
        row.blockedStart < end && row.blockedEnd > start ? Math.max(max, row.units) : max, 0)
      assert.equal(peak(start, end), expected, `[${start}, ${end})`)
    }
  }
})

test('coincident replacements preserve demand across a long chain', () => {
  const rows = Array.from({ length: 1000 }, (_, i) => ({
    blockedStart: i, blockedEnd: i + 1, units: 3,
  }))
  const peak = capacityProfile(rows)
  assert.equal(peak(500, 501), 3)
  assert.equal(peak(1000, 1001), 0)
  assert.equal(exceedsCapacity(rows, 5, peak), true)
  assert.equal(exceedsCapacity(rows, 6, peak), false)
})

test('wide reads and later narrow reads preserve half-open peaks across uneven tree leaves', () => {
  const rows = Array.from({ length: 2531 }, (_, i) => ({
    blockedStart: 2 * i, blockedEnd: 2 * i + 1, units: i + 1,
  }))
  const peak = capacityProfile(rows)
  for (let i = 0; i < 4; i++) assert.equal(peak(-1, 6000), rows.length)
  for (const start of [-1, 0, 1, 31, 32, 63, 512, 1093, 3999, 5055]) {
    for (const width of [1, 64, 98, 1024, 1025, 2047, 5024, 6000]) {
      const end = start + width
      const expected = rows.reduce((max, row) =>
        row.blockedStart < end && row.blockedEnd > start ? Math.max(max, row.units) : max, 0)
      assert.equal(peak(start, end), expected, `[${start}, ${end})`)
    }
  }
})
