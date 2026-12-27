import assert from 'node:assert/strict'

export const workers = 4
export const clients = 16
export const poolSizes = [1, 2, 4, 8]
export const expected = {
  same: 1,
  day: 16,
  parallel: 16,
  room: 1,
  buffer: 8,
  retry: 1,
  race: 1,
  desk: 4,
  hot: 5,
  spread: 20,
}
export const scenarios = [
  ...['same', 'day', 'parallel', 'room', 'buffer', 'retry', 'race', 'desk'].map((test) => [
    test,
    'direct',
  ]),
  ...['hot', 'spread'].flatMap((test) =>
    ['direct', 'process', 'scope'].map((mode) => [test, mode]),
  ),
]

function rotate(items, shift) {
  const pos = ((shift % items.length) + items.length) % items.length
  return [...items.slice(pos), ...items.slice(0, pos)]
}

// Keep the two adapter runs adjacent. Alternate the first writer for each
// case independently of its position in the round.
function adapters(size, round) {
  assert(poolSizes.includes(size))
  const pairs = scenarios.map(([test, mode], index) => {
    const pair = ['rc5', 'main'].map((profile) => ({ test, mode, profile, size }))
    return (index + round) % 2 ? pair.reverse() : pair
  })
  return rotate(pairs, round * 3).flat()
}

// Compare limits in the very same processes and database. Pair each order
// with its reverse. Over 24 rounds each variant occupies each position equally.
function pools(round) {
  const blocks = ['same', 'day', 'parallel', 'desk', 'hot', 'spread'].map((test, index) => {
    const direct = (test === 'desk' ? [2] : poolSizes).map((size) => ({ size, mode: 'direct' }))
    const limits =
      test === 'hot' || test === 'spread'
        ? [
            { size: 2, mode: 'process' },
            { size: 2, mode: 'scope' },
          ]
        : []
    const order = rotate([...direct, ...limits], index + Math.floor(round / 2))
    if (round % 2) order.reverse()
    return order.map((item) => ({ ...item, test, profile: 'main' }))
  })
  return rotate(blocks, round).flat()
}

export const plan = (size, round) => (size === 'compare' ? pools(round) : adapters(size, round))
export const key = ({ test, mode, profile, size }) => [test, mode, profile, size].join('/')
