import test from 'node:test'
import assert from 'node:assert/strict'
import { ConfigurationError, ReservationError, createReserve } from '@akariworks/reserve'
import { createRequestFactories, createReservationEngine, createReserveFactory } from '@akariworks/reserve/adapter'
import { executePreparedSeries, executeSeries } from '@akariworks/reserve-recurrence/adapter'
import { previewAvailability } from '@akariworks/reserve-recurrence/preview'
import { createWaitlist } from '@akariworks/reserve-waitlist'
import { bindWaitlist, createWaitlistFactory } from '@akariworks/reserve-waitlist/adapter'
import { reservationPlugin } from '@akariworks/reserve-payload'
import { reservationSeriesPlugin } from '@akariworks/reserve-payload/series'
import { waitlistPlugin } from '@akariworks/reserve-payload/waitlist'
import { memoryStorage } from '@akariworks/reserve-testing'
import { catalog, clock, historical, stage, visits } from './fixtures.ts'

const scope = 'clinic'
const actor = 'owner'
const authorize = () => ({ scope, principal: actor, department: 'therapy' })
const unexpected = () => assert.fail('storage must not open')
const plan = visits([stage])
const rule = { first: '2032-01-05', time: '09:00', timeZone: 'UTC', frequency: 'daily', count: 2 }
const unknown = path => error => error instanceof ConfigurationError && error instanceof ReservationError &&
  error.code === 'unknown_field' && error.path === path

test('host, series and queue writers reject stale configuration from JS spreads', async () => {
  for (const [options, path] of [
    [{ maxActivePerOwner: 1 }, 'maxActivePerOwner'],
    [{ constrants: {} }, 'constrants'],
    [{ holdMs: 1 }, 'holdMs'],
    [{ pendingMs: 1 }, 'pendingMs'],
    [{ plugins: [{ name: 'limit', constraints: { maxActivePerOwneR: 1 } }] }, 'plugins[0].constraints.maxActivePerOwneR'],
    [{ rules: {} }, 'rules'],
    [{ transitionPolicies: [] }, 'transitionPolicies'],
    [{ constraints: { maxActivePerOwneR: 1 } }, 'constraints.maxActivePerOwneR'],
    [{ settings: { maxActivePerOwner: 1 } }, 'settings.maxActivePerOwner'],
  ]) {
    // The low-level engine has no plugin registry.
    assert.throws(() => createReservationEngine({ storage: {}, actor, ...options }),
      unknown(options.plugins ? 'plugins' : path))
    for (const run of [
      () => createReserve({ storage: unexpected, ...options }),
      () => createReserveFactory(options),
      () => reservationPlugin({ authorize, ...options }),
      () => reservationSeriesPlugin({ authorize, authorizeSeries: authorize, ...options }),
      () => createWaitlist({ scope, reserve: options }),
      () => waitlistPlugin({ authorizeWaitlist: authorize, reserve: options }),
    ]) assert.throws(run, unknown(path), run.toString())
    await assert.rejects(executeSeries({ scope, actor, transaction: unexpected, ...options },
      'create', { rule, plan, key: 'series' }), unknown(path))
    await assert.rejects(previewAvailability({ actor, storage: {}, ...options }, { rule, plan }), unknown(path))
  }
})

test('waitlist options reject misplaced host rules outside reserve', () => {
  for (const path of ['constraints', 'settings', 'policies', 'plugins', 'maxActivePerOwner', 'resreve']) {
    const misplaced = { [path]: {} }
    assert.throws(() => createWaitlist({ scope, ...misplaced }), unknown(path))
    assert.throws(() => bindWaitlist({ scope, ...misplaced }, unexpected), unknown(path))
    assert.throws(() => waitlistPlugin({ authorizeWaitlist: authorize, ...misplaced }), unknown(path))
  }
})

test('request metadata survives but flat settings and constraints cannot be ignored', () => {
  const reserve = createReserve({ storage: unexpected })
  for (const path of ['settings', 'constraints', 'plugins', 'rules', 'transitionPolicies',
    'holdMs', 'pendingMs', 'slotStepMinutes', 'maxActivePerOwner',
    'cancellationNoticeMinutes', 'requiredCalendars', 'bookingPolicies', 'requestPolicies']) {
    assert.throws(() => reserve.forRequest({ ...authorize(), [path]: 1 }), unknown(path))
  }
  assert.ok(createReserve({ storage: () => memoryStorage(catalog()) }).forRequest(authorize()).bookings)
})

test('series and waitlist lock the owner before counting visits under the tightest quota', async () => {
  const storage = memoryStorage(catalog())
  const trace = []
  const config = {
    clock, constraints: { maxActivePerOwner: 3 }, plugins: [{ name: 'clinic-limit', constraints: { maxActivePerOwner: 1 } }],
  }
  const joined = run => storage.transaction(tx => run({
    ...tx, joined: true,
    transaction: work => work({
      ...tx,
      lockKey: async (kind, key) => {
        if (kind === 'owner') trace.push(['lock', key])
        return tx.lockKey(kind, key)
      },
      ownerClaims: async (...args) => {
        trace.push(['read', args[0]])
        return tx.ownerClaims(...args)
      },
    }),
  }))
  const series = {
    scope, actor, ...config,
    transaction: (_, run) => joined(store => run({ store, creation: async () => undefined, saveCreation: unexpected })),
  }
  const check = [['lock', actor], ['read', actor]]
  const preview = await previewAvailability({ ...config, actor, storage }, { rule, plan })
  assert.equal(preview.occurrences[1].reason, 'owner_limit')
  await assert.rejects(executeSeries(series, 'create', { rule, plan, key: 'series' }),
    { code: 'owner_limit', occurrence: 1 })
  assert.deepEqual(trace.splice(0), [...check, ...check])
  assert.equal(storage.inspect().claims.size, 0)

  const bind = createWaitlistFactory({ reserve: config })
  config.plugins[0].constraints.maxActivePerOwner = 5
  const queue = bind(scope, run => joined(store => run({
    store, replay: async () => undefined,
    next: async () => ({ owner: actor, state: { status: 'waiting', entryId: 'entry', revision: 1, plan } }),
    save: unexpected, record: unexpected,
  })))
  const api = createReserve({ storage: () => storage, clock }).forRequest(authorize())
  await api.bookings.create({ key: 'existing', plan: visits([{ ...stage, startTime: '2032-01-05T13:00Z' }]) })
  await assert.rejects(queue.match({ key: 'offer', plan }), { code: 'owner_limit' })
  assert.deepEqual(trace, check)
  assert.equal(storage.inspect().claims.size, 1)
})

test('Payload routes reject host settings from authorizers before opening storage', async () => {
  const misplaced = () => ({ ...authorize(), maxActivePerOwner: 2 })
  const series = reservationSeriesPlugin({ authorize: misplaced, authorizeSeries: misplaced })({})
  const queue = waitlistPlugin({ authorizeWaitlist: misplaced })({})
  for (const [plugin, path, input] of [
    [series, '/reserve/bookings/create', { plan, key: 'create' }],
    [series, '/reserve/series/create', { rule, plan, key: 'create' }],
    [queue, '/reserve/waitlist/join', { plan, key: 'join' }],
  ]) {
    const { handler } = plugin.endpoints.find(route => route.path === path)
    const req = { headers: new Headers({ 'Content-Type': 'application/json' }), json: async () => input }
    const response = await handler(req)
    assert.equal(response.status, 400)
    assert.deepEqual(await response.json(), { error: 'unknown_field' })
    await assert.rejects(handler({ ...req, transactionID: 'joined' }), unknown('maxActivePerOwner'))
  }
})

const migration = { scope, grants: { importClaims: true }, claims: [historical()] }

test('historical writes require a distinct grant and reject configuration overrides before storage', async () => {
  const host = createReserve({ storage: unexpected })
  for (const grants of [undefined, { manageCatalog: true }, { importClaims: 1 }]) {
    await assert.rejects(host.importClaims({ ...migration, grants }), { code: 'forbidden' })
  }
  for (const key of ['clock', 'pendingUntil', 'maxActivePerOwner', 'constraints', 'settings', 'plugins']) {
    await assert.rejects(host.importClaims({ ...migration, [key]: null }), { code: 'unknown_field' })
  }
  assert.equal('importClaims' in host.inTransaction({ storage: unexpected }), false)
})

test('historical preview and apply share the compiled owner quota and historical expiry', async () => {
  const store = memoryStorage(catalog())
  const trace = []
  const settings = { pendingUntil: 'start', pendingMs: 1 }
  const plugin = { name: 'clinic-limit', constraints: { maxActivePerOwner: 1 } }
  let now = clock()
  const host = createReserve({
    clock: () => now, settings, constraints: { maxActivePerOwner: 3 }, plugins: [plugin],
    storage: key => {
      assert.equal(key, scope)
      return {
        ...store,
        transaction: run => store.transaction(tx => run({
          ...tx,
          lockKey: (kind, key) => {
            trace.push([kind, key])
            return tx.lockKey(kind, key)
          },
          ownerClaims: (key, time) => {
            trace.push(['read', key, time])
            return tx.ownerClaims(key, time)
          },
        })),
      }
    },
  })
  settings.pendingUntil = 'end'
  plugin.constraints.maxActivePerOwner = 5
  const pending = { ...historical('pending'), status: 'pending' }
  const batch = { ...migration, claims: [pending] }
  assert.equal((await host.importClaims(batch)).planned, 1)
  assert.deepEqual(trace.splice(0), [['read', actor, now]])
  assert.equal(store.inspect().claims.size, 0)
  const apply = { ...batch, dryRun: false }
  assert.equal((await host.importClaims(apply)).inserted, 1)
  assert.deepEqual(trace.splice(0), [['owner', actor], ['read', actor, now]])
  const start = Date.parse(stage.startTime)
  assert.equal(store.inspect().claims.get('pending').expiresAt, start)
  assert.equal((await host.importClaims(apply)).unchanged, 1)
  now = start - 1
  for (const dryRun of [true, false]) {
    await assert.rejects(host.importClaims({ ...migration, dryRun }), { code: 'owner_limit' })
  }
  assert.equal(store.inspect().claims.size, 1)
  now = start
  assert.equal((await host.importClaims({ ...migration, dryRun: false })).inserted, 1)
})

test('request-only adapters reject unsupported host options from JS spreads', () => {
  for (const [path, value] of [['delivery', { leaseMs: 30000 }], ['clock', clock], ['newId', () => 'id']]) {
    const options = { [path]: value }
    assert.throws(() => reservationPlugin({ authorize, ...options }), unknown(path))
    assert.throws(() => reservationSeriesPlugin({ authorize, authorizeSeries: authorize, ...options }), unknown(path))
    if (path === 'delivery') {
      assert.throws(() => createWaitlistFactory({ reserve: options }), unknown(path))
      assert.throws(() => waitlistPlugin({ authorizeWaitlist: authorize, reserve: options }), unknown(path))
    } else assert.doesNotThrow(() => createWaitlistFactory({ reserve: options }))
  }
})

test('native series previews apply request vetoes after host and plugin policies', async () => {
  const calls = []
  const rules = code => ({ booking: [{ code, allows() {
    calls.push(code)
    return code !== 'request'
  } }] })
  const result = await previewAvailability({
    actor, clock, storage: memoryStorage(catalog()), policies: rules('host'),
    plugins: [{ name: 'clinic', policies: rules('plugin') }], requestPolicies: rules('request'),
  }, { rule, plan })
  assert.deepEqual(result.occurrences.map(row => row.reason), ['policy_denied', 'policy_denied'])
  assert.deepEqual(calls, ['host', 'plugin', 'request', 'host', 'plugin', 'request'])
})

test('shared factories keep a stable host and isolate series requests, including replay', async () => {
  const constraints = { maxActivePerOwner: 2 }
  const { series } = createRequestFactories({ constraints, clock })
  constraints.maxActivePerOwner = 5
  const identity = { scope, actor }
  assert.throws(() => series({ ...identity, constraints }), unknown('constraints'))
  const first = series(identity)
  const second = series({ ...identity, actor: 'different', timezone: 'Europe/Warsaw' })
  assert.equal(first.options().maxActivePerOwner, 2)
  assert.equal(second.options().actor, 'different')
  assert.equal(second.options().timezone, 'Europe/Warsaw')
  assert.equal(first.options().timezone, 'UTC')
  assert.equal(first.options().actor, actor)
  const receipt = { seriesId: 'original' }
  const replay = series({ ...identity, offering: 'gone', requestPolicies: { booking: [{}] } })
  const result = await executePreparedSeries({
    ...replay,
    transaction: (_, work) => work({ store: { joined: true }, creation: async () => ({ matches: true, receipt }) }),
  }, 'create', { key: 'original', plan, rule })
  assert.equal(result, receipt)
  assert.throws(replay.options, { code: 'unknown_offering' })
})

test('Payload rejects unsupported media before parsing or authorizing all route families', async () => {
  const booking = reservationSeriesPlugin({ authorize: unexpected, authorizeSeries: unexpected })({})
  const queue = waitlistPlugin({ authorizeWaitlist: unexpected })({})
  for (const { handler } of [...booking.endpoints, ...queue.endpoints]) {
    for (const headers of [new Headers(), new Headers({ 'Content-Type': 'text/plain' })]) {
      const req = { headers, json: unexpected }
      const response = await handler(req)
      assert.equal(response.status, 415)
      assert.equal(response.headers.get('cache-control'), 'no-store')
      assert.deepEqual(await response.json(), { error: 'unsupported_media_type' })
      await assert.rejects(handler({ ...req, transactionID: 1 }), { code: 'unsupported_media_type', status: 415 })
    }
  }
})

test('Payload rejects unsupported actor fields before storage, preserving unrelated metadata', async () => {
  for (const key of ['grants', 'externalBusy', 'policies', 'timezone', 'providers', 'offering']) {
    const invalid = () => ({ ...authorize(), [key]: {} })
    const routes = waitlistPlugin({ authorizeWaitlist: invalid })({}).endpoints
    if (['grants', 'externalBusy'].includes(key)) {
      const config = reservationSeriesPlugin({ authorize, authorizeSeries: invalid })({})
      routes.push(config.endpoints.find(r => r.path.endsWith('/series/create')))
    }
    for (const { handler } of routes) {
      const req = { headers: new Headers({ 'Content-Type': 'Application/JSON; charset=utf-8' }),
        json: async () => ({ key: 'create', rule, plan }) }
      await assert.rejects(handler({ ...req, transactionID: 1 }), unknown(key))
    }
  }
})

test('Payload hides unexpected failures on standalone routes and propagates them to a checkout', async () => {
  const failure = new Error('private failure')
  const deny = () => { throw failure }
  const config = reservationSeriesPlugin({ authorize: deny, authorizeSeries: deny })({})
  const queue = waitlistPlugin({ authorizeWaitlist: deny })({})
  for (const [routes, path, input] of [
    [config, '/bookings/create', { key: 'create', plan }],
    [config, '/series/create', { key: 'create', plan, rule }],
    [queue, '/waitlist/join', { key: 'join', plan }],
  ]) {
    const { handler } = routes.endpoints.find(route => route.path.endsWith(path))
    const req = { headers: new Headers({ 'Content-Type': 'application/json' }),
      json: async () => input, payload: { logger: { error() {} } } }
    const response = await handler(req)
    assert.equal(response.status, 500)
    assert.deepEqual(await response.json(), { error: 'internal_error' })
    await assert.rejects(handler({ ...req, transactionID: 1 }), error => error === failure)
  }
})
