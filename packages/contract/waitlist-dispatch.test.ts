import test from 'node:test'
import assert from 'node:assert/strict'
import type { Join, Offer } from '@akariworks/reserve-waitlist'
import { MatchBacklogFull, matchDispatcher, slotKey } from '../examples/waitlist/dispatch.ts'
import { stage, visits } from './fixtures.ts'

const window = {
  serviceId: 'other', from: stage.startTime, to: '2032-01-05T09:01Z',
  resourceSets: [['staff0', 'a'], ['b', 'staff0']],
}
const job = (key: string) => ({ window: structuredClone(window), key })
const slot = (from: string, to: string) => slotKey('clinic', { window: { ...window, from, to } }, 'staff0')

test('one-minute windows group only on the same instant, scope and mandatory practitioner', () => {
  const first = slotKey('clinic', { window }, 'staff0')
  assert.ok(first)
  assert.equal(first, slot('2032-01-05T10:00+01:00', '2032-01-05T10:01+01:00'))
  assert.equal(first, slotKey('clinic', { window: {
    ...window, serviceId: 'visit', resourceSets: undefined, resourceIds: ['staff0'],
  } }, 'staff0'))
  assert.notEqual(first, slotKey('branch', { window }, 'staff0'))
  assert.notEqual(slot('2032-10-31T02:30+02:00', '2032-10-31T02:31+02:00'),
    slot('2032-10-31T02:30+01:00', '2032-10-31T02:31+01:00'))
  const both = { window: { ...window, resourceSets: [['x|y', 'y']] } }
  assert.notEqual(slotKey('clinic', both, 'x|y'), slotKey('clinic|x', both, 'y'))
})

test('no slot inferred for flexible, unknown or interchangeable resources or exact plans', () => {
  assert.equal(slotKey('clinic', { window }), undefined)
  assert.equal(slotKey('clinic', { window }, 'a'), undefined)
  assert.equal(slotKey('clinic', { window: {
    ...window, resourceSets: undefined, resourceIds: ['staff0', 'staff1'],
  } }, 'staff0'), undefined)
  assert.equal(slotKey('clinic', { window: { ...window, additionalRanges: [
    { from: '2032-01-05T16:00Z', to: '2032-01-05T16:01Z' },
  ] } }, 'staff0'), undefined)
  assert.equal(slot('2032-01-05T09:00Z', '2032-01-05T11:00Z'), undefined)
  assert.equal(slot('2032-01-05T09:00:01Z', '2032-01-05T09:01:01Z'), undefined)
  assert.equal(slotKey('clinic', { plan: visits([stage]) }, 'staff0'), undefined)
  assert.throws(() => slot('2032-02-31T09:00Z', '2032-02-31T09:01Z'), /invalid_time/)
})

test('a busy slot holds no extra permit and does not block a different start for the same person', async () => {
  const calls: Join[] = []
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const match = matchDispatcher('clinic', {
    async match(input) {
      calls.push(input)
      if (input.key === 'first') await gate
      return null
    },
  }, { concurrency: 2, maxOutstanding: 3 })
  const first = match(job('first'), 'staff0')
  const next = job('next')
  const waiting = match(next, 'staff0')
  next.window.resourceSets[0][0] = 'changed'
  const other = match({ key: 'other', window: {
    ...window, from: '2032-01-05T10:00Z', to: '2032-01-05T10:01Z',
  } }, 'staff0')
  await assert.rejects(match(job('overflow')), MatchBacklogFull)
  await other
  assert.deepEqual(calls.map(c => c.key), ['first', 'other'])
  release()
  await Promise.all([first, waiting])
  assert.deepEqual(calls[2], job('next'))
  await match(job('overflow'))
  assert.equal(calls.length, 4)
})

test('replays, null results and failures never settle or discard another delivery', async () => {
  const offer: Offer = { entryId: 'previous', plan: { steps: [] }, expiresAt: 1, revision: 2, status: 'offered' }
  const seen: string[] = []
  const dispatch = matchDispatcher('clinic', {
    match(input) {
      seen.push(input.key)
      if (input.key === 'throw') throw Error('sync')
      if (input.key === 'reject') return Promise.reject(Error('async'))
      return Promise.resolve(input.key === 'retry' ? offer : null)
    },
  }, { concurrency: 3, maxOutstanding: 6 })
  const keys = ['retry', 'retry', 'throw', 'reject', 'empty', 'last']
  const results = await Promise.allSettled(keys.map(key => dispatch(job(key), 'staff0')))
  assert.deepEqual(seen, keys)
  assert.deepEqual(results.map(r => r.status === 'fulfilled' ? r.value : r.reason.message),
    [offer, offer, 'sync', 'async', null, null])
})

test('unclassified work shares the concurrency limit and invalid bounds fail immediately', async () => {
  let active = 0, peak = 0
  const worker = { async match() {
    peak = Math.max(peak, ++active)
    await Promise.resolve()
    active--
    return null
  } }
  for (const [concurrency, maxOutstanding] of [[0, 3], [1.5, 3], [1, Infinity], [3, 2]])
    assert.throws(() => matchDispatcher('clinic', worker, { concurrency, maxOutstanding }), RangeError)
  const match = matchDispatcher('clinic', worker, { concurrency: 2, maxOutstanding: 5 })
  await Promise.all(Array.from({ length: 5 }, (_, i) => match(job(String(i)))))
  assert.equal(peak, 2)
})
