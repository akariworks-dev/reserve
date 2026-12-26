import test from 'node:test'
import assert from 'node:assert/strict'
import { localDatabase, warmPool } from './pg-benchmark.mjs'
import { admission, pilotCases } from './traffic-pilot.mjs'
import { jobs, stats } from './traffic.mjs'

test('benchmark connections are restricted to the disposable loopback database', () => {
  const valid = 'postgres://127.0.0.1:5432/reserve_contract'
  assert.equal(localDatabase(valid), valid)
  for (const url of [valid + '?host=other', valid + '_other', valid.replace('127.0.0.1', 'other'),
    valid.replace('postgres:', 'http:')]) assert.throws(() => localDatabase(url))
})

test('warmup releases even late connections after a partial failure', async () => {
  const released = []
  let i = 0
  await assert.rejects(warmPool({ async connect() {
    const id = i++
    if (id === 1) throw Error('unavailable')
    if (id === 2) await new Promise(resolve => setImmediate(resolve))
    return { release: () => released.push(id) }
  } }, 3), /unavailable/)
  assert.deepEqual(released.sort(), [0, 2])
})

test('failed statistics flush drains all queries before releasing clients', async () => {
  const events = []
  let i = 0
  await assert.rejects(warmPool({ connect() {
    const id = i++
    return {
      async query() {
        if (id === 0) throw Error('flush failed')
        await new Promise(resolve => setImmediate(resolve))
        events.push('complete')
      },
      release() { events.push('released') },
    }
  } }, 2, 'SELECT 1'), /flush failed/)
  assert.deepEqual(events, ['complete', 'released', 'released'])
})

test('each traffic block contains the intended mix with unique job identifiers', () => {
  const queue = jobs(16)
  assert.equal(queue.length, 1600)
  assert.equal(new Set(queue.map(job => JSON.stringify(job))).size, 1600)
  for (let b = 0; b < 16; b++) {
    const groups = Object.groupBy(queue.filter(j => j.block === b), j => j.op)
    assert.deepEqual(Object.fromEntries(Object.entries(groups).map(([k, v]) => [k, v.length])),
      { search: 55, check: 15, book: 10, hold: 8, confirm: 5, reschedule: 4, cancel: 3 })
  }
})

test('traffic percentiles use nearest ranks and reject missing samples', () => {
  assert.deepEqual(stats(Array.from({ length: 100 }, (_, i) => 100 - i)),
    { n: 100, p50: 50, p95: 95, p99: 99, max: 100 })
  assert.throws(() => stats([null]))
  assert.throws(() => stats([]))
})

test('admission preserves FIFO order, bounds execution and recovers after failure', async () => {
  assert.throws(() => admission(0))
  const run = admission(2)
  const order = []
  let active = 0, peak = 0
  const attempts = Array.from({ length: 100 }, (_, i) => run(async () => {
    order.push(i)
    peak = Math.max(peak, ++active)
    await new Promise(resolve => setImmediate(resolve))
    active--
    if (i === 0) throw Error('failed call')
  }))
  const results = await Promise.allSettled(attempts)
  assert.equal(peak, 2)
  assert.equal(results.filter(r => r.status === 'rejected').length, 1)
  assert.deepEqual(order, Array.from({ length: 100 }, (_, i) => i))
  assert.equal(await run(() => 42), 42)
})

test('pilot balances measured time, concurrency and order in each comparison', () => {
  const cases = pilotCases()
  for (const clients of [100, 500]) {
    const pair = cases.filter(c => c.clients === clients && c.seconds === 225)
    assert.deepEqual(pair.map(c => c.processes), clients === 100 ? [2, 4, 4, 2] : [4, 2, 2, 4])
    assert(pair.every(c => c.cap === 0))
  }
  assert.deepEqual(cases.filter(c => c.seconds === 60).map(c => c.cap), [0, 32, 32, 0])
})
