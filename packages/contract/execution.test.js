import test from 'node:test'
import assert from 'node:assert/strict'
import { operations } from '@reserve/contracts'
import { createReserve } from '@reserve/engine'
import { reservationPlugin } from '@reserve/payload'
import { createReserveClient, ReserveApiError } from '@reserve/sdk'
import { memoryStorage } from '@reserve/testing'
import { catalog, clock, query, stage, visits } from './fixtures.js'

const context = { scope: 'alpha', principal: 'customer' }
const ref = ({ id, revision }) => ({ id, revision })
const input = { plan: visits([stage]), key: 'first' }

function setup(wrap = (tx) => tx) {
  const traces = []
  const observations = []
  const store = memoryStorage(catalog())
  const storage = {
    ...store,
    transaction: (work) =>
      store.transaction((tx) => {
        const trace = []
        traces.push(trace)
        const methods = Object.fromEntries(
          Object.entries(tx).map(([key, run]) => [
            key,
            (...args) => {
              trace.push(key)
              return run(...args)
            },
          ]),
        )
        return work(wrap(methods))
      }),
  }
  const api = createReserve({
    storage: () => storage,
    clock,
    rules: { maxActivePerOwner: 1 },
    outbox: ['billing'],
    observe: (event) => observations.push(event),
  }).forRequest(context)
  return { api, traces, observations, store }
}

test('every public operation has one observation and only commands open a write transaction', async () => {
  const { api, traces, observations, store } = setup()
  const seen = new Set()
  async function run(operation, args, action) {
    const [group, method] = operation.split('.')
    seen.add(operation)
    const begin = traces.length
    const receipt = await api[group][method](args)
    assert.deepEqual(
      observations.splice(0).map((e) => [e.operation, e.outcome]),
      [[operation, 'success']],
    )
    if (!action) {
      assert.equal(traces.length, begin)
      return receipt
    }
    assert.equal(traces.length, begin + 1)
    const trace = traces[begin]
    assert.deepEqual(trace.slice(0, 3), ['lockCommand', 'command', 'lockKey'])
    assert.ok(trace.indexOf('lock') > 2)
    assert.deepEqual(trace.slice(-6), [
      'save',
      'record',
      'enqueue',
      'lockKey',
      'queueHead',
      'setDelivery',
    ])
    assert.equal(store.inspect().events.at(-1).action, action)
    const state = store.inspect()
    assert.deepEqual(await api[group][method](args), receipt)
    assert.deepEqual(
      observations.splice(0).map((e) => [e.operation, e.outcome]),
      [[operation, 'replay']],
    )
    assert.equal(traces.length, begin + 2)
    assert.deepEqual(traces.at(-1), ['lockCommand', 'command'])
    assert.deepEqual(store.inspect(), state)
    return receipt
  }
  const [offer] = await run('availability.search', { ...query, projection: 'first' })
  const { plan } = offer
  const { id, ...step } = plan.steps[0]
  assert.equal((await run('availability.check', step)).available, true)
  assert.deepEqual(await run('availability.evaluate', { plan }), { available: true })
  const plans = await run('availability.findPlans', {
    range: query.range,
    limit: 1,
    steps: [{ id, serviceId: step.serviceId, resources: query.resources }],
  })
  assert.deepEqual(plans[0].plan, plan)
  const hold = await run('holds.create', { key: 'first', plan }, 'hold')
  await run('holds.release', { ...ref(hold), key: 'release' }, 'release')
  const second = await run('holds.create', { key: 'second', plan }, 'hold')
  const purchase = await run('holds.convert', { ...ref(second), key: 'buy' }, 'convert')
  const booking = await run('bookings.confirm', { ...ref(purchase), key: 'confirm' }, 'confirm')
  const move = { ...ref(booking), startTime: '2032-01-05T11:00Z' }
  const preview = await run('bookings.previewReschedule', move)
  const moved = await run('bookings.reschedule', { ...move, key: 'move' }, 'reschedule')
  const view = await run('bookings.get', { id: moved.id })
  assert.deepEqual(view, { ...moved, ...preview })
  await run('bookings.cancel', { ...ref(moved), key: 'cancel' }, 'cancel')
  await run('bookings.create', { key: 'create', plan }, 'create')
  assert.deepEqual(seen, new Set(operations.map((r) => r.operation)))
  const state = store.inspect()
  assert.equal(state.events.length, 8)
  assert.equal(state.commands.size, 8)
  assert.equal(state.deliveries.size, 8)
})

test('the SDK and Payload use the same routes and reject extra fields before authorization', async () => {
  const { api, traces, observations } = setup()
  let authorized = 0
  const { endpoints } = reservationPlugin({
    authorize() {
      authorized++
      return null
    },
  })({})
  const signal = new AbortController().signal
  const urls = []
  const client = createReserveClient({
    baseURL: '/custom///',
    fetch: async (url, init) => {
      urls.push(url)
      assert.equal(init.signal, signal)
      const endpoint = endpoints.find((e) => '/custom' + e.path === url)
      assert.equal(init.method.toLowerCase(), endpoint.method)
      return endpoint.handler({ json: async () => JSON.parse(init.body) })
    },
  })
  for (const { group, name, operation, path } of operations) {
    const invalid = { principal: 'another-customer' }
    const error = { code: 'unknown_field', status: 400 }
    await assert.rejects(api[group][name](invalid), error)
    assert.equal(observations.at(-1).operation, operation)
    assert.equal(observations.at(-1).outcome, 'invalid')
    await assert.rejects(client[group][name](invalid, signal), error)
    assert.equal(urls.at(-1), '/custom' + path)
  }
  assert.equal(authorized, 0)
  assert.equal(urls.length, operations.length)
  assert.equal(observations.length, operations.length)
  assert.equal(traces.length, 0)
  await assert.rejects(client.bookings.create(input, signal), { code: 'forbidden', status: 403 })
  assert.equal(authorized, 1)
})

test('command parsing precedes locks and another action cannot reuse a receipt', async () => {
  const { api, traces, store } = setup()
  await assert.rejects(api.holds.create({ ...input, plan: { steps: [] } }), {
    code: 'invalid_input',
  })
  await assert.rejects(api.bookings.reschedule({ key: 'bad', id: 'visit', revision: 1 }), {
    code: 'invalid_input',
  })
  assert.equal(traces.length, 0)
  await api.bookings.create(input)
  const before = store.inspect()
  await assert.rejects(api.holds.create(input), { code: 'key_reused', status: 409 })
  assert.deepEqual(traces.at(-1), ['lockCommand', 'command'])
  assert.deepEqual(store.inspect(), before)
})

test('a late outbox failure rolls the entire command back before reporting the outcome', async () => {
  let fail = true
  const { api, store, observations } = setup((tx) => ({
    ...tx,
    async setDelivery(...args) {
      await tx.setDelivery(...args)
      if (fail) throw Error('queue unavailable')
    },
  }))
  const initial = store.inspect()
  await assert.rejects(api.holds.create(input), /queue unavailable/)
  assert.deepEqual(store.inspect(), initial)
  fail = false
  const receipt = await api.holds.create(input)
  assert.deepEqual(await api.holds.create(input), receipt)
  assert.deepEqual(
    observations.map((e) => e.outcome),
    ['error', 'success', 'replay'],
  )
  assert.equal(store.inspect().events.length, 1)
})

test('a preview cannot authorize a move across a concurrent catalog change', async () => {
  let change = false
  const { api, store, traces } = setup((tx) => {
    let locked = false
    return {
      ...tx,
      async lock(...args) {
        await tx.lock(...args)
        locked = true
      },
      async services(ids) {
        const rows = await tx.services(ids)
        if (change && locked) rows.get('visit').bufferTimeAfter = 10
        return rows
      },
    }
  })
  const original = await api.bookings.create(input)
  const move = { ...ref(original), startTime: '2032-01-05T11:00Z' }
  const before = store.inspect()
  await api.bookings.previewReschedule(move)
  assert.deepEqual(store.inspect(), before)
  change = true
  await assert.rejects(api.bookings.reschedule({ ...move, key: 'move' }), {
    code: 'catalog_changed',
  })
  assert.deepEqual(traces.at(-1).slice(3), ['claim', 'services', 'lock', 'claim', 'services'])
  assert.deepEqual(store.inspect(), before)
})

test('locked rows replace catalog reads only for this command and only for the proposed resources', async () => {
  const ranges = []
  let mode = 'ok'
  const { api, traces, store } = setup((tx) => ({
    ...tx,
    async lock(resources, services) {
      await tx.lock(resources, services)
      const seed = catalog()
      const rows = {
        resources: new Map(
          seed.resources.filter((row) => resources.includes(row.id)).map((row) => [row.id, row]),
        ),
        services: new Map(
          seed.services.filter((row) => services.includes(row.id)).map((row) => [row.id, row]),
        ),
      }
      if (mode === 'edited') rows.services.get('visit').bufferTimeAfter = 5
      if (mode === 'missing') rows.resources.delete('staff1')
      if (mode === 'disabled') rows.resources.get('staff1').active = false
      return rows
    },
    busy(ids, ...args) {
      ranges.push(ids)
      return tx.busy(ids, ...args)
    },
  }))
  const receipt = await api.bookings.create(input)
  assert.deepEqual(traces.at(-1).slice(3, 7), ['services', 'lock', 'busy', 'ownerClaims'])
  const move = {
    ...ref(receipt),
    key: 'move',
    plan: visits([{ ...stage, resource: 'staff1' }]),
  }
  const state = store.inspect()
  for (const [change, code] of [
    ['edited', 'catalog_changed'],
    ['missing', 'catalog_changed'],
    ['disabled', 'resource_unavailable'],
  ]) {
    mode = change
    await assert.rejects(api.bookings.reschedule(move), { code })
    assert.deepEqual(store.inspect(), state)
  }
  mode = 'ok'
  const result = await api.bookings.reschedule(move)
  assert.equal(result.revision, 2)
  assert.deepEqual(ranges.at(-1), ['pool', 'staff1'])
  assert.deepEqual(traces.at(-1).slice(3, 9), [
    'claim',
    'services',
    'lock',
    'claim',
    'busy',
    'ownerClaims',
  ])
  assert.deepEqual(await api.bookings.reschedule(move), result)
  assert.deepEqual(traces.at(-1), ['lockCommand', 'command'])
})

test('SDK errors keep the HTTP status and a string code even for nonstandard responses', async () => {
  for (const [body, code] of [
    [{ error: 'slot_taken' }, 'slot_taken'],
    [{ error: { message: 'proxy failure' } }, 'request_failed'],
    [{ error: 429 }, 'request_failed'],
    [{ error: false }, 'request_failed'],
    [null, 'request_failed'],
    ['<html>Bad gateway</html>', 'request_failed'],
  ]) {
    const client = createReserveClient({
      fetch: async () =>
        new Response(typeof body === 'string' ? body : JSON.stringify(body), { status: 409 }),
    })
    await assert.rejects(client.bookings.create(input), (error) => {
      assert.ok(error instanceof ReserveApiError)
      assert.equal(error.status, 409)
      assert.equal(error.code, code)
      assert.equal(error.message, code)
      return true
    })
  }
})
