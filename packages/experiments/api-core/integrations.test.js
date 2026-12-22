import { microsoftSchedule } from '@akariworks/reserve-calendar/microsoft'
import { setTimeout as delay } from 'node:timers/promises'
import { createSingleFlight } from '@akariworks/single-flight'
import test from 'node:test'
import assert from 'node:assert/strict'
import { hashKey } from '@akariworks/key'
import { createKeyedQueue } from '@akariworks/queue'
import { createReserveMetrics } from '@akariworks/reserve/worker'
import { googleFreeBusy } from '@akariworks/reserve-calendar/google'
import { memoryStorage } from '@akariworks/reserve-testing'
import { catalog, clock, stage, visits } from '../../contract/fixtures.js'
import { createReserve } from './host.ts'
import { diagnostics, shareToken } from './integrations.ts'

test('16 concurrent Google reads share only credential loading and start fresh later', async () => {
  const binding = { scope: 'clinic', bindingId: 'schedule' }
  const input = { binding, coverage: { from: clock(), to: clock() + 60000 } }
  for (const share of [false, true]) {
    let loads = 0
    let requests = 0
    const load = async () => 'token-' + ++loads
    const read = googleFreeBusy({
      binding, calendarId: 'staff', accessToken: share ? shareToken(load) : load,
      request: async (_, { body }) => {
        requests++
        const { timeMin, timeMax } = JSON.parse(body)
        return Response.json({ timeMin, timeMax, calendars: { staff: { busy: [] } } })
      },
    })
    await Promise.all(Array.from({ length: 16 }, () => read(input)))
    assert.equal(loads, share ? 1 : 16)
    assert.equal(requests, 16)
    await read(input)
    assert.equal(loads, share ? 2 : 17)
  }
})

test('credential failures are shared only within one generation and never cached', async () => {
  let calls = 0
  const old = shareToken(async () => {
    if (++calls === 1) throw Error('expired')
    return 'renewed'
  })
  const rotated = shareToken(async () => 'different')
  const result = await Promise.allSettled([old(), old(), rotated()])
  assert.equal(result[0].status, 'rejected')
  assert.equal(result[1].reason, result[0].reason)
  assert.equal(result[2].value, 'different')
  assert.equal(await old(), 'renewed')
})

test('observer failures and unsubscription preserve metrics, booking and replay', async () => {
  const { observe, subscribe } = diagnostics()
  const calls = []
  subscribe(() => { throw Error('broken listener') })
  subscribe(async () => { throw Error('rejected exporter') })
  const off = subscribe(event => calls.push(event.outcome))
  const metrics = []
  subscribe(createReserveMetrics({
    createCounter: name => ({ add: (_, labels) => metrics.push([name, labels.outcome]) }),
    createHistogram: () => ({ record() {} }),
  }))
  const store = memoryStorage(catalog())
  const api = createReserve({ storage: () => store, clock, observe })
    .forRequest({ scope: 'clinic', principal: 'customer' })
  const input = { key: 'checkout', plan: visits([stage]) }
  const result = await api.bookings.create(input)
  off()
  assert.deepEqual(await api.bookings.create(input), result)
  await assert.rejects(api.bookings.create({ ...input, key: 'other' }), { code: 'slot_taken' })
  assert.deepEqual(calls, ['success'])
  assert.deepEqual(metrics.filter(([name]) => name === 'reserve.operations').map(([, outcome]) => outcome),
    ['success', 'replay', 'conflict'])
  assert.equal(store.inspect().claims.size, 1)
})

test('the keyed queue serializes per database object and recovers after rejection', async () => {
  const queue = createKeyedQueue()
  const db = {}
  const gate = Promise.withResolvers()
  const order = []
  const first = queue.enqueue(db, async () => { await gate.promise; throw Error('rollback') })
  const next = queue.enqueue(db, () => order.push('same database'))
  await queue.enqueue({}, () => order.push('other database'))
  assert.deepEqual(order, ['other database'])
  gate.resolve()
  await assert.rejects(first, /rollback/)
  await next
  assert.deepEqual(order, ['other database', 'same database'])
  assert.equal(queue.hasPending(db), false)
})

test('a structured key cannot replace the persisted command intent byte-for-byte', async () => {
  const store = memoryStorage(catalog())
  const api = createReserve({ storage: () => store, clock }).forRequest({ scope: 'clinic', principal: 'customer' })
  const plan = visits([stage])
  await api.bookings.create({ key: 'buy', plan })
  const [{ intent }] = store.inspect().commands.values()
  assert.throws(() => hashKey(['customer', 'create', undefined, undefined, plan]), TypeError)
  assert.notEqual(hashKey(JSON.parse(intent)), intent)
})

// Negative control. Joining by command key bypasses the second intent check.
test('sharing booking writes by key would hide key_reused', async () => {
  const store = memoryStorage(catalog())
  const api = createReserve({ storage: () => store, clock }).forRequest({ scope: 'clinic', principal: 'customer' })
  const first = { key: 'checkout', plan: visits([stage]) }
  const changed = { key: first.key, plan: visits([{ ...stage, resource: 'staff1' }]) }
  const flight = createSingleFlight()
  const unsafe = input => flight.run(input.key, () => api.bookings.create(input))
  const results = await Promise.all([unsafe(first), unsafe(changed)])
  assert.equal(results[0].id, results[1].id)
  await assert.rejects(api.bookings.create(changed), { code: 'key_reused', status: 409 })
})

test('one Microsoft caller can time out while another still uses the shared credential', async () => {
  const binding = { scope: 'clinic', bindingId: 'schedule' }
  const input = { binding, coverage: { from: clock(), to: clock() + 60000 } }
  const mailbox = 'staff@example.test'
  const gate = Promise.withResolvers()
  let loads = 0
  let requests = 0
  const accessToken = shareToken(async signal => {
    loads++
    await gate.promise
    signal.throwIfAborted()
    return 'shared'
  })
  const read = timeoutMs => microsoftSchedule({
    binding, mailbox, accessToken, timeoutMs,
    request: async (_, { headers }) => {
      requests++
      assert.equal(headers.Authorization, 'Bearer shared')
      return Response.json({ value: [{ scheduleId: mailbox, scheduleItems: [] }] })
    },
  })(input)
  const slow = read(10000)
  // AbortSignal.timeout uses unreferenced timers. Keep the loader bounded in the test.
  const watchdog = setTimeout(() => gate.reject(Error('deadline missed')), 2000)
  try {
    await assert.rejects(read(5), { name: 'TimeoutError' })
  } finally {
    clearTimeout(watchdog)
    gate.resolve()
  }
  assert.equal((await slow).complete, true)
  assert.equal(loads, 1)
  assert.equal(requests, 1)
})

test('a cooperative refresh timeout clears the flight for a later attempt', async () => {
  assert.throws(() => shareToken(async () => 'token', 0), RangeError)
  let calls = 0
  const load = shareToken(async signal => {
    if (++calls === 1) await delay(2000, undefined, { signal })
    return 'renewed'
  }, 5)
  const first = load()
  assert.equal(load(), first)
  await assert.rejects(first, { name: 'AbortError' })
  assert.equal(await load(), 'renewed')
  assert.equal(calls, 2)
})
