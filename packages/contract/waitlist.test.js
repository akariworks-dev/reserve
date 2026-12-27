import { waitlistJournal } from '../payload/waitlist-journal.js'
import { preference, queueId, selectPlan } from '../waitlist/preference.js'
import { windowReads } from '../waitlist/windowReads.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { bindWaitlist } from '@akariworks/reserve-waitlist/adapter'
import { createWaitlistHandler, createWaitlist } from '@akariworks/reserve-waitlist'
import { clock, stage, visits } from './fixtures.ts'
import { window, clientFor } from './waitlist-fixture.js'

const plan = visits([stage])

test('one multi-window attempt reuses matching reads and refreshes on a clock rewind', async () => {
  const reads = []
  const writer = { busy: () => 'fresh' }
  const store = {
    joined: true,
    services: async ids => new Map(ids.map(id => [id, {}])),
    busy: async (...args) => { reads.push(args); return [] },
    ownerClaims: async (...args) => { reads.push(args); return [] },
    transaction: work => work(writer),
  }
  const reader = windowReads(store)
  const ids = ['staff0']
  const catalog = await reader.services(['first'])
  assert.equal(await reader.services(['first']), catalog)
  assert.equal((await reader.services(['other'])).has('first'), false)
  for (const now of [10, 11, 9]) {
    await reader.busy(ids, 1, 2, now)
    await reader.ownerActivity('a', now)
  }
  assert.deepEqual(reads, [[ids, 1, 2, 10, undefined], ['a', 10], [ids, 1, 2, 9, undefined], ['a', 9]])
  await reader.busy(ids, 1, 3, 10)
  await reader.busy(['staff1'], 1, 3, 10)
  await reader.ownerActivity('b', 10)
  assert.equal(reads.length, 7)
  assert.equal(await reader.transaction(tx => tx.busy()), 'fresh')
})

test('waitlist commands reject independent booking storage before journal access', async () => {
  const worker = bindWaitlist({ scope: 'clinic', reserve: { clock } }, work => work({
    store: { joined: false }, replay: () => assert.fail('journal read'),
  }))
  const rejected = { code: 'joined_storage_required', status: 503 }
  await assert.rejects(worker.match({ key: 'offer', plan }), rejected)
  await assert.rejects(worker.forOwner('a').join({ key: 'join', plan }), rejected)
})

test('shutdown during a waitlist claim settles the token before returning without sending', async () => {
  for (const mode of ['empty', 'claimed', 'release failed']) {
    const controller = new AbortController()
    const reason = Error('shutdown')
    const disconnected = Error('release failed')
    const finishes = []
    let token, claims = 0, sends = 0
    const worker = bindWaitlist({
      scope: 'clinic', reserve: { clock },
      webhook: {
        endpoint: 'https://receiver.test/events', secret: 'example-signing-key',
        fetch: async () => { sends++; throw Error('unexpected send') },
      },
    }, work => work({
      async claim(now, until, id) {
        claims++
        token = id
        controller.abort(reason)
        if (mode !== 'empty') return { event: { eventId: 'first', status: 'waiting' }, attempts: 8 }
      },
      async finish(...args) {
        finishes.push(args)
        if (mode === 'release failed') throw disconnected
        return true
      },
    }))
    await assert.rejects(worker.drain({ signal: AbortSignal.abort(reason) }), e => e === reason)
    assert.equal(claims, 0)
    await assert.rejects(worker.drain({ signal: controller.signal }),
      e => e === (mode === 'release failed' ? disconnected : reason))
    assert.equal(claims, 1)
    assert.equal(sends, 0)
    assert.deepEqual(finishes, mode === 'empty' ? [] : [['first', token, 'interrupted', clock()]])
  }
})

test('waitlist rejects invalid inputs before acquiring a connection', async () => {
  const queue = bindWaitlist({
    scope: 'clinic', webhook: { endpoint: 'https://receiver.test/events', secret: 'example-signing-key' },
  }, () => assert.fail('unexpected transaction'))
  assert.throws(() => queue.forOwner(''), { code: 'invalid_input' })
  assert.throws(() => queue.forOwner('a', 1.5), { code: 'invalid_input' })
  const a = queue.forOwner('a')
  await assert.rejects(a.get(''), { code: 'invalid_input' })
  await assert.rejects(a.join({ plan, key: 'join', priority: 3 }), { code: 'unknown_field' })
  await assert.rejects(a.join({ plan: { steps: [] }, key: 'join' }), { code: 'invalid_input' })
  await assert.rejects(a.accept({ entryId: 'x', revision: 0, key: 'x' }), { code: 'invalid_input' })
  for (const name of ['poll', 'drain', 'expire']) {
    const input = name === 'expire' ? { key: 'x' } : {}
    await assert.rejects(queue[name]({ ...input, limt: 1 }), { code: 'unknown_field' })
    for (const limit of [null, 0, 1.5, 101])
      await assert.rejects(queue[name]({ ...input, limit }), { code: 'invalid_input' })
  }
})

test('waitlist HTTP routes restrict actions and reject untrusted fields', async () => {
  const owner = createWaitlist({ scope: 'clinic' }).forOwner('a')
  const client = clientFor(owner)
  const names = ['get', 'join', 'accept', 'decline', 'leave']
  const custom = clientFor(Object.fromEntries(names.map(name => [name, () => assert.fail('unexpected queue call')])))
  for (const name of names) {
    await assert.rejects(custom[name]({ owner: 'other' }), { code: 'unknown_field', status: 400 })
    await assert.rejects(custom[name](null), { code: 'invalid_input', status: 400 })
  }
  const invalid = { code: 'invalid_input', status: 400 }
  for (const name of ['accept', 'decline', 'leave']) {
    const input = { entryId: 'e', revision: 1, key: 'k' }
    for (const patch of [{ entryId: '' }, { revision: 0 }, { revision: 2 ** 53 }, { key: '' }])
      await assert.rejects(custom[name]({ ...input, ...patch }), invalid)
  }
  await assert.rejects(custom.join({ plan: { steps: [] }, key: 'a' }), invalid)
  await assert.rejects(custom.join({ window, key: '' }), invalid)
  await assert.rejects(custom.join({ window: { ...window, to: window.from }, key: 'a' }), { code: 'invalid_range' })
  await assert.rejects(clientFor(null).get({ entryId: 'x' }), { status: 401 })
  await assert.rejects(client.get({ entryId: 'x', owner: 'other' }), { code: 'unknown_field' })
  await assert.rejects(client.join({ window, key: 'a', scope: 'other' }), { code: 'unknown_field' })
  await assert.rejects(client.join({ window, plan, key: 'a' }), { code: 'invalid_input' })
  await assert.rejects(client.join({ key: 'a', window: { ...window, to: window.from } }), { code: 'invalid_range' })
  const handle = createWaitlistHandler({ resolveOwner: () => owner })
  const request = (path, method, type) => handle(new Request('https://clinic.test/api/reserve/waitlist/' + path,
    { method, headers: { 'content-type': type } }))
  for (const [path, method, type, status] of [['poll','POST','application/json',404],
    ['join','GET','text/plain',405], ['join','POST','text/plain',415], ['join','POST','application/json',400]]) {
    const response = await request(path, method, type)
    assert.equal(response.status, status)
    assert.equal(response.headers.get('cache-control'), 'no-store')
  }
})

test('a locked Payload waitlist read identifies one update and never supplies cached state', async () => {
  const identity = (kind, id) => kind + ':' + id
  const state = { entryId: 'a', status: 'waiting', revision: 1, plan }
  const row = { identity: identity('entry', 'a'), id: 7, body: { state, owner: 'guest' } }
  let reads = 0
  const journal = waitlistJournal({}, {
    identity, canReuseEntry: () => true,
    async one(key) { reads++; return key === row.identity ? row : undefined },
    async update(id, data) {
      assert.equal(id, row.id)
      assert.equal(data.body.owner, 'guest')
      row.body = data.body
    },
  })
  await journal.read('guest', 'a', true)
  await assert.rejects(journal.save({ ...state, entryId: 'b' }, null), /Missing waitlist entry/)
  await journal.save({ ...state, status: 'withdrawn', revision: 2 }, null)
  assert.equal(reads, 2)
  assert.equal((await journal.read('guest', 'a', false)).state.revision, 2)
  assert.equal(await journal.read('other', 'a', true), undefined)
  await journal.save({ ...state, status: 'withdrawn', revision: 2 }, null)
  assert.equal(reads, 5)
})

test('Payload queue pages batch unique keys and skip duplicate tails without losing the cursor', async () => {
  const keys = Array.from({ length: 101 }, (_, i) => String(i).padStart(3, '0'))
  let rows = keys, calls = 0
  const journal = waitlistJournal({}, {
    async list(where, sort, limit) {
      calls++
      assert.equal(sort, 'queueRef')
      return rows.filter(key => key > (where.queueRef?.greater_than ?? '')).slice(0, limit)
        .map(queueRef => ({ queueRef, kind: 'waiting', body: { state: { status: 'waiting' } } }))
    },
  })
  const page = async (after, limit) => (await journal.page(after, clock(), limit)).map(row => row.queue)
  assert.deepEqual(await page('', 100), keys.slice(0, 100))
  assert.equal(calls, 1)
  rows = [...Array(40).fill(keys[1]), ...keys.slice(2)]
  assert.deepEqual(await page(keys[0], 25), keys.slice(1, 26))
  assert.equal(calls, 3)
  assert.deepEqual(await page(keys[99], 25), keys.slice(100))
})

test('poll validates the locked entry and isolates an invalid stored window', async () => {
  const keys = ['a'.repeat(64), 'b'.repeat(64)]
  const seen = []
  const worker = bindWaitlist({ scope: 'clinic', reserve: { clock } }, work => work({
    store: { joined: true },
    due: async () => [],
    page: async () => keys.map(queue => ({ queue, state: { window } })),
    async next(queue) {
      seen.push(queue)
      if (queue === keys[0]) return { owner: 'a', state: { window: { ...window, to: window.from } } }
    },
    replay: () => assert.fail('poll has no replay key'),
  }))
  const page = await worker.poll()
  assert.deepEqual(seen, keys)
  assert.deepEqual(page.errors, [{ queue: keys[0], code: 'invalid_range' }])
})

test('waitlist windows stop at local midnight across DST and skipped civil dates', async () => {
  for (const [timezone, from, to, start, end] of [
    ['Europe/Warsaw', '2027-03-27T23:00Z', '2027-03-28T22:00Z', '2027-03-28', '2027-03-29'],
    ['Europe/Warsaw', '2027-10-30T22:00Z', '2027-10-31T23:00Z', '2027-10-31', '2027-11-01'],
    ['Pacific/Apia', '2011-12-29T10:00Z', '2011-12-31T10:00Z', '2011-12-29', '2012-01-01'],
  ]) {
    const window = { from, to, serviceId: 'visit', resourceIds: ['staff0'], guestCount: 1 }
    await selectPlan({ window }, { availability: { search({ range }) {
      assert.deepEqual(range, { from: start, to: end })
      return []
    } } }, timezone, Date.parse(from) - 1)
  }
})

test('multi-window joins reject ambiguous or unbounded ranges before storage', async () => {
  const owner = bindWaitlist({ scope: 'clinic' }, () => assert.fail('unexpected transaction')).forOwner('a')
  const range = { from: window.from, to: window.to }
  for (const additionalRanges of [null, [], Array(16).fill(range), [null], Array(2),
    [{ ...range, to: range.from }], [{ ...range, from: '2031-09-10T09:00Z' }],
    [{ ...range, to: '2032-05-01T10:00Z' }], [{ ...range, serviceId: 'other' }]]) {
    await assert.rejects(owner.join({ key: 'join', window: { ...window, additionalRanges } }),
      e => ['invalid_range', 'invalid_input', 'unknown_field'].includes(e.code))
  }
})

test('resource sets reject ambiguous, repeated and oversized selections before storage', async () => {
  const worker = bindWaitlist({ scope: 'clinic' }, () => assert.fail('unexpected transaction'))
  const owner = worker.forOwner('a')
  const sdk = clientFor({ join: () => assert.fail('unexpected join') })
  const { from, to, serviceId } = window
  const check = async (choice, code = 'invalid_input') => {
    const request = { key: 'join', window: { from, to, serviceId, ...choice } }
    for (const target of [owner, sdk, worker]) {
      await assert.rejects(target === worker ? worker.match(request) : target.join(request), { code, status: 400 })
    }
  }
  const ids = Array.from({ length: 101 }, (_, i) => String(i))
  await check({})
  await check({ resourceSets: [['room']], resourceIds: ['staff'] })
  for (const resourceSets of [null, [], ['staff'], [null], [[]], [['']], [['a\0b']], Array(1),
    [Array(1)], [ids.slice(0, 17)], ids.map(id => [id]), ids.slice(1).map(id => [ids[0], id])]) {
    await check({ resourceSets })
  }
  await check({ resourceSets: [['room', 'room']] }, 'duplicate_resource')
  await check({ resourceSets: [['staff', 'room'], ['room', 'staff']] }, 'duplicate_alternative')
})

test('resource sets keep complete teams separate and reuse singleton queue identities', async () => {
  const { from, to, serviceId } = window
  const sets = resourceSets => preference({ window: { from, to, serviceId, resourceSets } })
  assert.deepEqual(sets([['staff1'], ['staff0']]), preference({ window }))
  const original = [['c', 'a,b'], ['b,c', 'a']]
  const choice = sets(original)
  assert.deepEqual(choice.window.resourceSets, [['a', 'b,c'], ['a,b', 'c']])
  assert.deepEqual(original, [['c', 'a,b'], ['b,c', 'a']])
  assert.equal(queueId(choice), queueId(sets([['a', 'b,c'], ['a,b', 'c']])))
  assert.notEqual(queueId(choice), queueId(sets([['a', 'c'], ['a,b', 'b,c']])))
  const calls = []
  await selectPlan({ window: { ...choice.window, additionalRanges: [
    { from: '2032-01-05T13:00Z', to: '2032-01-05T14:00Z' },
  ] } }, { availability: { search(request) { calls.push(request); return [] } } }, 'UTC', clock())
  assert.equal(calls.length, 2)
  for (const call of calls) {
    assert.equal(call.projection, 'first')
    assert.equal(call.resources, undefined)
    assert.deepEqual(call.alternatives.map(team => team.resources), choice.window.resourceSets)
    assert.equal(new Set(call.alternatives.map(team => team.id)).size, 2)
  }
})

test('poll diagnostics report a missed head without disclosing owner context or changing default pages', async () => {
  const key = 'b'.repeat(64)
  const worker = bindWaitlist({ scope: 'clinic', reserve: { clock } }, work => work({
    store: { joined: true }, due: async () => [], page: async () => [{ queue: key }], next: async () => undefined,
  }))
  const empty = { expired: [], offers: [], errors: [], after: null }
  assert.deepEqual(await worker.poll(), empty)
  assert.deepEqual(await worker.poll({ diagnostics: false }), empty)
  assert.deepEqual(await worker.poll({ diagnostics: true }),
    { ...empty, diagnostics: [{ queue: key, outcome: 'deferred' }] })
  await assert.rejects(worker.poll({ diagnostics: 'true' }), { code: 'invalid_input' })
})
