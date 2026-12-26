import test from 'node:test'
import assert from 'node:assert/strict'
import { createReservationEngine } from '@akariworks/reserve/adapter'
import { memoryStorage } from '@akariworks/reserve-testing'
import { catalog, clock, stage, visits } from './fixtures.ts'
import { executeSeries } from '@akariworks/reserve-recurrence/adapter'
import { previewAvailability } from '@akariworks/reserve-recurrence/preview'

const rule = { first: '2032-01-05', time: '09:00', timeZone: 'UTC', frequency: 'daily', count: 3 }
const plan = visits([stage])
const context = (seed = catalog()) => ({ storage: memoryStorage(seed), clock, actor: 'owner' })
const reasons = result => result.occurrences.map(row => row.reason ?? 'ok')
const next = { ...stage, resource: 'staff1', startTime: '2032-01-06T09:00:00Z' }

test('native series preview and creation reject the same unknown rule field', async () => {
  const ctx = { ...context(), scope: 'series', transaction: () => assert.fail('unexpected journal access') }
  const input = { plan, rule: { ...rule, exlude: [rule.first] } }
  await assert.rejects(previewAvailability(context(), input), { code: 'unknown_field' })
  await assert.rejects(executeSeries(ctx, 'create', { ...input, key: 'buy' }), { code: 'unknown_field' })
})

test('earlier proposals expire at the confirmation deadline and release quota', async () => {
  for (const delay of [999, 1000]) {
    const ctx = context()
    let now = clock(), reads = 0
    const busy = ctx.storage.busy
    ctx.storage.busy = (...args) => {
      if (++reads === 2) now += delay
      return busy(...args)
    }
    const result = await previewAvailability({ ...ctx, clock: () => now,
      settings: { pendingMs: 1000 }, constraints: { maxActivePerOwner: 1 } },
    { plan, rule: { ...rule, exclude: ['2032-01-06'] } })
    assert.deepEqual(reasons(result), delay === 999 ? ['ok', 'owner_limit'] : ['pending_expired', 'ok'])
    assert.equal(result.occurrences[0].index, 0)
    assert.equal('plan' in result.occurrences[0], delay === 999)
    assert.equal(ctx.storage.inspect().claims.size, 0)
  }
})

test('a series cannot commit bookings independently of its journal', async () => {
  const store = memoryStorage(catalog())
  const ctx = { scope: 'series', actor: 'owner', clock,
    transaction: (_, work) => work({
      store, creation: () => assert.fail('journal read'), load: () => assert.fail('journal read'),
    }) }
  const rejected = { code: 'joined_storage_required', status: 503 }
  await assert.rejects(executeSeries(ctx, 'create', { rule, plan, key: 'create' }), rejected)
  await assert.rejects(executeSeries(ctx, 'cancel', {
    seriesId: crypto.randomUUID(), revision: 1, key: 'cancel', targets: [],
  }), rejected)
  assert.equal(store.inspect().claims.size, 0)
})

test('native series commands reject fields from other operations before storage access', async () => {
  const ctx = { scope: 'series', actor: 'owner', clock, transaction: () => assert.fail('unexpected storage access') }
  for (const [name, input] of [
    ['preview', { key: 'client', rule, plan }], ['get', { fromIndex: 1 }], ['previewCancellation', { shift: {} }],
    ['changeOccurrence', { shift: {} }], ['previewMove', { key: 'client' }],
    ['cancel', { shift: {} }], ['reschedule', { action: 'cancel' }],
  ]) {
    await assert.rejects(executeSeries(ctx, name, input), { code: 'unknown_field', status: 400 })
  }
  await assert.rejects(executeSeries(ctx, 'create', { key: '', rule: { owner: 'other' } }), { code: 'invalid_input' })
})

test('invalid series IDs and impossible preview ranges never open a transaction', async () => {
  const ctx = { scope: 'series', actor: 'owner', clock, transaction: () => assert.fail('unexpected transaction') }
  const input = { seriesId: 'bad' }
  const shift = { time: '12:00' }
  for (const [name, request] of [
    ['get', input], ['previewMove', { ...input, shift }], ['previewCancellation', input],
    ['cancel', { ...input, key: 'cancel', revision: 1, targets: [] }],
  ]) await assert.rejects(executeSeries(ctx, name, request), { code: 'invalid_series_id', status: 400 })
  for (const fromIndex of [-1, 0.5, 100, null]) {
    const range = { seriesId: crypto.randomUUID(), fromIndex }
    const error = { code: 'invalid_index', status: 400 }
    await assert.rejects(executeSeries(ctx, 'previewCancellation', range), error)
    await assert.rejects(executeSeries(ctx, 'previewMove', { ...range, shift }), error)
  }
})

test('a different worker shares the booked pool, preview never writes or mutates the template', async () => {
  const ctx = context()
  await createReservationEngine(ctx).bookings.create({ key: 'existing', plan: visits([next]) })
  const before = ctx.storage.inspect()
  const original = structuredClone(plan)
  const result = await previewAvailability(ctx, { rule, plan })
  assert.equal(result.available, false)
  assert.deepEqual(reasons(result), ['ok', 'slot_taken', 'ok'])
  assert.deepEqual(ctx.storage.inspect(), before)
  assert.deepEqual(plan, original)
  const retry = await previewAvailability(ctx, { rule: { ...rule, exclude: ['2032-01-06'] }, plan })
  assert.equal(retry.available, true)
  assert.deepEqual(retry.occurrences.map(row => row.index), [0, 2])
})

test('prior multi-step visits consume capacity, rejected visits do not block later ones', async () => {
  const template = visits([stage, next])
  const ctx = context()
  const result = await previewAvailability(ctx, { rule, plan: template })
  assert.deepEqual(reasons(result), ['ok', 'slot_taken', 'ok'])
  assert.equal(result.occurrences[2].plan.steps[1].startTime, '2032-01-08T09:00:00.000Z')
  const seed = catalog()
  seed.resources.at(-1).quantity = 2
  assert.equal((await previewAvailability(context(seed), { rule, plan: template })).available, true)
  assert.equal(ctx.storage.inspect().claims.size, 0)
})

test('buffers end exclusively even across occurrences', async () => {
  for (const minutes of [60, 61]) {
    const seed = catalog()
    seed.services[0].bufferTimeAfter = minutes
    const template = visits([stage, { ...next, startTime: '2032-01-06T07:00:00Z' }])
    seed.resources[1].schedules[0].recurringSlots.forEach(slot => { slot.startTime = '07:00' })
    const result = await previewAvailability(context(seed), { rule, plan: template })
    assert.deepEqual(reasons(result), minutes === 60 ? ['ok', 'ok', 'ok'] : ['ok', 'slot_taken', 'ok'])
  }
})

test('quota counts accepted occurrences once per visit', async () => {
  const ctx = { ...context(), constraints: { maxActivePerOwner: 2 } }
  assert.deepEqual(reasons(await previewAvailability(ctx, { rule, plan })), ['ok', 'ok', 'owner_limit'])
})

test('external busy time blocks a visit and incomplete coverage aborts the preview', async () => {
  const start = Date.parse(next.startTime)
  const source = {
    code: 'room', version: 'v1', maxAgeMs: 1000, asOf: clock(), coverage: 'complete',
    intervals: [{ resource: 'pool', blockedStart: start, blockedEnd: start + 3600000 }],
  }
  const ctx = { ...context(), providers: [source], constraints: { requiredCalendars: [{ code: source.code, maxAgeMs: source.maxAgeMs }] } }
  assert.deepEqual(reasons(await previewAvailability(ctx, { rule, plan })), ['ok', 'slot_taken', 'ok'])
  source.coverage = { from: start - 86400000, to: start + 3600000 }
  await assert.rejects(previewAvailability(ctx, { rule, plan }), { code: 'calendar_unavailable' })
  assert.equal(ctx.storage.inspect().claims.size, 0)
})

test('guest demand carries across visits with per-guest capacity', async () => {
  const seed = catalog()
  Object.assign(seed.resources.at(-1), { quantity: 3, capacityMode: 'per-guest' })
  const template = visits([{ ...stage, guestCount: 2 }, { ...next, guestCount: 2 }])
  const result = await previewAvailability(context(seed), { rule, plan: template })
  assert.deepEqual(reasons(result), ['ok', 'slot_taken', 'ok'])
})

test('Warsaw opening hours follow local starts across the spring transition', async () => {
  const timezone = 'Europe/Warsaw'
  const ctx = { ...context(), timezone }
  const weekly = { ...rule, first: '2032-03-21', timeZone: timezone, frequency: 'weekly' }
  const result = await previewAvailability(ctx, { rule: weekly, plan })
  assert.equal(result.available, true)
  assert.deepEqual(result.occurrences.map(row => row.plan.steps[0].startTime), [
    '2032-03-21T08:00:00.000Z', '2032-03-28T07:00:00.000Z', '2032-04-04T07:00:00.000Z',
  ])
  const early = await previewAvailability(ctx, { rule: { ...weekly, time: '08:00' }, plan })
  assert.deepEqual(reasons(early), Array(3).fill('outside_schedule'))
})

const ref = { id: 'consultation', version: 1 }
const delegated = { rule, autoAssign: 'doctor', plan: { ...plan, definition: ref } }
function assignmentContext(assignment) {
  return { ...context(), offering: ref.id, definitions: [{ ...ref, steps: [{
    key: 'doctor', serviceId: 'visit', resources: { anyOf: ['staff0', 'staff1'] }, assignment,
  }] }] }
}

test('a common assignee preview keeps the deadline reason and original occurrence index', async () => {
  const ctx = assignmentContext('least-loaded')
  ctx.definitions[0].steps[0].resources.anyOf = ['staff0']
  let now = clock()
  const busy = ctx.storage.busy
  ctx.storage.busy = (ids, from, ...args) => {
    if (from >= Date.parse('2032-01-07T09:00Z')) now = clock() + 1000
    return busy(ids, from, ...args)
  }
  const input = { ...delegated, rule: { ...rule, exclude: [rule.first] }, sameAssignee: true }
  const result = await previewAvailability({ ...ctx, settings: { pendingMs: 1000 }, clock: () => now }, input)
  assert.equal(result.available, false)
  assert.equal(result.reason, 'pending_expired')
  assert.equal(result.occurrences[0].index, 1)
  assert.equal(result.occurrences[0].reason, 'pending_expired')
})

test('common assignment rejects a changed duration under lock before writing the first visit', async () => {
  for (const returnCatalog of [true, false]) {
    const { storage, ...settings } = assignmentContext('least-loaded')
    let locked = false, writes = 0
    const context = {
      ...settings, scope: 'series',
      transaction: (_, run) => storage.transaction(tx => {
        const writer = {
          ...tx,
          async services(ids) {
            const rows = await tx.services(ids)
            if (locked) rows.set('visit', { ...rows.get('visit'), duration: 90 })
            return rows
          },
          async lock(ids, services) {
            locked = true
            if (returnCatalog) return { resources: await tx.resources(ids), services: await writer.services(services) }
          },
          async save(claim) { writes++; await tx.save(claim) },
        }
        return run({
          store: { ...writer, joined: true, transaction: work => work(writer) },
          creation: async () => undefined,
          saveCreation: async () => {},
        })
      }),
    }
    await assert.rejects(executeSeries(context, 'create', { ...delegated, sameAssignee: true, key: 'drift' }),
      { code: 'catalog_changed', status: 409 })
    assert.equal(writes, 0)
    assert.equal(storage.inspect().claims.size, 0)
  }
})

test('same-assignee creation supports adapters that lock without returning catalog rows', async () => {
  const { storage, ...settings } = assignmentContext('least-loaded')
  let reads = 0
  const context = {
    ...settings, scope: 'series',
    transaction: (_, run) => storage.transaction(tx => run({
      store: { ...tx, joined: true, transaction: work => work({
        ...tx, lock: async () => {},
        services: async ids => { reads++; return tx.services(ids) },
      }) },
      creation: async () => undefined,
      saveCreation: async () => {},
    })),
  }
  const created = await executeSeries(context, 'create', { ...delegated, sameAssignee: true, key: 'team' })
  assert.equal(created.assignee, 'staff0')
  assert.equal(created.occurrences.length, 3)
  assert.ok(reads > 0)
  assert.equal(storage.inspect().claims.size, 3)
})

test('common assignment and writes share one configuration, replay skips request facts', async () => {
  const { storage, ...settings } = assignmentContext('least-loaded')
  const constraints = { maxActivePerOwner: 3 }
  const providers = []
  let saved
  const context = {
    ...settings, scope: 'series', constraints, providers,
    transaction: (_, run) => storage.transaction(tx => run({
      store: { ...tx, joined: true, transaction: work => work(tx) },
      creation: async () => {
        if (saved) return { matches: true, receipt: saved }
        constraints.maxActivePerOwner = 1
        settings.definitions[0].steps[0].resources.anyOf = ['staff1']
      },
      saveCreation: async (_, intent, receipt) => { saved = receipt },
    })),
  }
  const command = { ...delegated, sameAssignee: true, key: 'team' }
  const created = await executeSeries(context, 'create', command)
  assert.equal(created.assignee, 'staff0')
  assert.equal(created.occurrences.length, 3)
  providers.push({})
  assert.deepEqual(await executeSeries(context, 'create', command), created)
  await assert.rejects(previewAvailability({ ...context, storage }, command), { code: 'invalid_provider' })
  assert.equal(storage.inspect().claims.size, 3)
})

for (const strategy of ['round-robin', 'least-loaded', 'best-fit']) {
  test(strategy + ' selects per visit or finds a single available specialist across all dates', async () => {
    const ctx = assignmentContext(strategy)
    const api = createReservationEngine({ storage: ctx.storage, actor: 'other', clock })
    await api.bookings.create({ key: 'last', plan: visits([{
      ...stage, service: 'other', startTime: '2032-01-07T09:00Z',
    }]) })
    const before = ctx.storage.inspect()
    const separate = await previewAvailability(ctx, delegated)
    const people = result => result.occurrences.map(row => row.plan.steps[0].resourceIds[0])
    assert.deepEqual(people(separate), ['staff0', 'staff0', 'staff1'])
    const together = await previewAvailability(ctx, { ...delegated, sameAssignee: true })
    assert.equal(together.assignee, 'staff1')
    assert.deepEqual(people(together), ['staff1', 'staff1', 'staff1'])
    assert.deepEqual(ctx.storage.inspect(), before)
    assert.deepEqual(delegated.plan.steps[0].resourceIds, ['staff0'])
    const excluded = await previewAvailability(ctx, {
      ...delegated, sameAssignee: true, rule: { ...rule, exclude: ['2032-01-07'] },
    })
    assert.equal(excluded.assignee, 'staff0')
  })
}

test('delegated series require the trusted versioned step and reject invalid modes', async () => {
  const ctx = assignmentContext('least-loaded')
  for (const command of [{ rule, plan, autoAssign: 'doctor' }, { ...delegated, sameAssignee: 'yes' },
    { rule, plan, sameAssignee: true }, { ...delegated, autoAssign: 'visit-0' }]) {
    await assert.rejects(previewAvailability(ctx, command), { code: 'invalid_assignment' })
  }
  await assert.rejects(previewAvailability(ctx, {
    ...delegated, sameAssignee: true, plan: { ...plan, definition: { ...ref, version: 2 } },
  }), { code: 'definition_changed' })
})

test('common selection reloads quota and occupancy if the clock moves behind the cached read', async () => {
  for (const limit of [false, true]) {
    const ctx = assignmentContext('least-loaded')
    const expiry = clock() + 1000
    let now = expiry
    const start = Date.parse(stage.startTime)
    const end = start + 3600000
    ctx.storage.ownerActivity = async (actor, readAt) => readAt >= expiry ? [] : [{
      id: 'existing', status: 'held', expiresAt: expiry, lines: [{ endTime: new Date(end).toISOString() }],
    }]
    ctx.storage.busy = async (ids, from, to, readAt) => {
      // The first worker fails on day two. The next one must recheck day one.
      if (limit || from === start) now = expiry - 1
      if (limit) return []
      if (from === start + 86400000) return [{ resource: 'staff0', blockedStart: from, blockedEnd: to, units: 1 }]
      return from <= start && readAt < expiry
        ? [{ resource: 'staff1', blockedStart: start, blockedEnd: end, expiresAt: expiry, units: 1 }] : []
    }
    const result = await previewAvailability({ ...ctx, clock: () => now,
      constraints: limit ? { maxActivePerOwner: 1 } : {} },
    { ...delegated, rule: { ...rule, count: limit ? 1 : 2 }, sameAssignee: true })
    assert.equal(result.available, false)
    assert.equal(result.reason, limit ? 'owner_limit' : 'no_common_assignee')
  }
})

test('common selection shares catalog and occupancy reads across candidates', async () => {
  const ctx = assignmentContext('least-loaded')
  const api = createReservationEngine({ storage: ctx.storage, actor: 'other', clock })
  await api.bookings.create({ key: 'last', plan: visits([{
    ...stage, service: 'other', startTime: '2032-01-07T09:00Z',
  }]) })
  const reads = {}
  for (const name of ['resources', 'services', 'busy']) {
    const read = ctx.storage[name]
    ctx.storage[name] = (...args) => {
      reads[name] = (reads[name] ?? 0) + 1
      return read(...args)
    }
  }
  const result = await previewAvailability(ctx, { ...delegated, sameAssignee: true })
  assert.equal(result.assignee, 'staff1')
  assert.deepEqual(reads, { services: 1, resources: 1, busy: 4 })
})

test('continuity preserves quota diagnostics and calendar coverage checks after early failures', async () => {
  const ctx = assignmentContext('round-robin')
  const command = { ...delegated, sameAssignee: true }
  const limited = await previewAvailability({ ...ctx, constraints: { maxActivePerOwner: 2 } }, command)
  assert.equal(limited.reason, 'owner_limit')
  const source = { code: 'calendar', version: 'v1', maxAgeMs: 1000, asOf: clock(),
    coverage: { from: Date.parse(rule.first), to: Date.parse('2032-01-07') },
    intervals: [{ resource: 'pool', blockedStart: Date.parse(stage.startTime),
      blockedEnd: Date.parse('2032-01-05T10:00Z') }] }
  await assert.rejects(previewAvailability({ ...ctx, providers: [source], constraints: { requiredCalendars: [{ code: source.code, maxAgeMs: source.maxAgeMs }] } },
    command), { code: 'calendar_unavailable' })
})

function advanceDuringRead(ctx, first, finish) {
  let now = first - 1
  const busy = ctx.storage.busy
  ctx.storage.busy = (ids, from, ...args) => {
    if (from > first) now = finish
    return busy(ids, from, ...args)
  }
  return { ...ctx, clock: () => now }
}

test('a confirmation deadline at the exact start cannot be renewed by retrying preview', async () => {
  const first = Date.parse(stage.startTime)
  const ctx = advanceDuringRead(context(), first, first)
  const result = await previewAvailability({ ...ctx, settings: { pendingUntil: 'end', pendingMs: 1 } }, { plan, rule })
  assert.deepEqual(reasons(result), ['pending_expired', 'ok', 'ok'])
})

test('a late read drops elapsed proposals before counting quota or multi-step occupancy', async () => {
  const first = Date.parse(stage.startTime)
  for (const [pendingUntil, end, expected] of [
    ['start', first, ['past', 'ok', 'ok']],
    ['end', first, ['ok', 'ok', 'owner_limit']],
    ['end', first + 1, ['past', 'ok', 'ok']],
  ]) {
    const ctx = advanceDuringRead(context(), first, end)
    const options = { ...ctx, settings: { pendingUntil }, constraints: { maxActivePerOwner: 2 } }
    const result = await previewAvailability(options, { rule, plan })
    assert.deepEqual(reasons(result), expected)
    assert.equal(result.occurrences[0].available, expected[0] === 'ok')
    assert.equal(ctx.storage.inspect().claims.size, 0)
  }

  const ctx = advanceDuringRead(context(), first, first + 1)
  const result = await previewAvailability(ctx, { rule, plan: visits([stage, next]) })
  assert.deepEqual(reasons(result), ['past', 'ok', 'slot_taken'])
  assert.ok(!('plan' in result.occurrences[0]))
})

test('continuity never offers an assignee after the first included visit passes its deadline', async () => {
  const first = Date.parse(next.startTime)
  const ctx = advanceDuringRead(assignmentContext('least-loaded'), first, first + 1)
  const result = await previewAvailability(ctx, {
    ...delegated, rule: { ...rule, exclude: [rule.first] }, sameAssignee: true,
  })
  assert.equal(result.available, false)
  assert.equal(result.reason, 'past')
  assert.equal(result.assignee, undefined)
  assert.equal(result.occurrences[0].index, 1)
  assert.equal(result.occurrences[0].reason, 'past')
})

test('a second elapsed start stops the preview with its original index instead of retrying forever', async () => {
  const ctx = context()
  const first = Date.parse(stage.startTime)
  let now = first - 1
  let passes = 0
  const busy = ctx.storage.busy
  ctx.storage.busy = (ids, from, ...args) => {
    if (from === first + 3 * 86400000) {
      passes++
      now = passes === 1 ? first : first + 2 * 86400000
    }
    return busy(ids, from, ...args)
  }
  await assert.rejects(previewAvailability({ ...ctx, clock: () => now, settings: { pendingUntil: 'start' } },
    { plan, rule: { ...rule, count: 4, exclude: ['2032-01-06'] } }),
    { status: 409, code: 'past', occurrence: 2 })
  assert.equal(passes, 2)
  assert.equal(ctx.storage.inspect().claims.size, 0)
})

test('one preview reuses catalog reads while each occurrence checks live occupancy', async () => {
  const reads = {}
  const storage = memoryStorage({ ...catalog(), onRead(name) { reads[name] = (reads[name] ?? 0) + 1 } })
  const ctx = { storage, actor: 'owner', clock }
  const input = { rule: { ...rule, count: 100 }, plan }
  const result = await previewAvailability(ctx, input)
  assert.equal(result.occurrences.length, 100)
  assert.equal(result.available, true)
  assert.deepEqual(reads, { services: 1, resources: 1, busy: 100 })

  // A second call must observe the changed catalog even with the same reader.
  await storage.transaction(tx => tx.updateCatalog('resources', { ...catalog().resources[0], active: false }))
  const fresh = await previewAvailability(ctx, { rule, plan })
  assert.deepEqual(reasons(fresh), Array(3).fill('resource_unavailable'))
  assert.deepEqual(reads, { services: 2, resources: 2, busy: 103 })
})

test('preview reads only bookings at or after the requested original index', async () => {
  const seriesId = crypto.randomUUID()
  const reads = []
  const occurrences = [0, 2].map(index => ({ index, receipt: { id: 'b' + index, revision: 1 } }))
  const ctx = { scope: 'series', actor: 'owner', clock, transaction: (_, run) => run({
    load: () => ({ intent: { rule }, revision: 1, baseline: new Map(), receipt: { seriesId, occurrences } }),
    store: { claim: id => {
      reads.push(id)
      return { id, actor: 'owner', revision: 1, status: 'confirmed', expiresAt: null, plan }
    } },
  }) }
  const cancel = fromIndex => executeSeries(ctx, 'previewCancellation', { seriesId, fromIndex })
  await assert.rejects(cancel(3), { code: 'invalid_index' })
  assert.deepEqual(reads, [])
  assert.deepEqual((await cancel(2)).command.targets, [{ index: 2, revision: 1 }])
  assert.deepEqual(reads, ['b2'])

  const beforeStart = () => Date.parse(stage.startTime) - 1
  await assert.rejects(executeSeries({ ...ctx, clock: beforeStart }, 'previewMove',
    { seriesId, fromIndex: 2, shift: { time: '08:00' } }), { code: 'past_start', status: 409, occurrence: 2 })
  assert.deepEqual(reads, ['b2', 'b2'])
})

test('batch edits use the earliest step and reject an unreadable stored start', async () => {
  const seriesId = crypto.randomUUID()
  const receipt = { id: 'visit', revision: 1, status: 'confirmed', expiresAt: null }
  const plan = visits([{ ...stage, startTime: '2032-01-05T11:00Z' }, stage])
  const journal = {
    store: { claim: async () => ({ ...receipt, actor: 'owner', plan }) },
    load: async () => ({
      intent: { rule: { ...rule, count: 1 } }, revision: 1, baseline: new Map(),
      receipt: { seriesId, occurrences: [{ index: 0, receipt, startTime: stage.startTime, day: rule.first }] },
    }),
  }
  const ctx = { scope: 'series', actor: 'owner', clock: () => Date.parse(stage.startTime),
    transaction: async (_, work) => work(journal) }
  const move = () => executeSeries(ctx, 'previewMove', { seriesId, shift: { time: '12:00' } })
  const cancel = () => executeSeries(ctx, 'previewCancellation', { seriesId })
  for (const preview of [move, cancel]) {
    assert.deepEqual((await preview()).skipped, [{ index: 0, reason: 'started' }])
  }
  plan.steps[1].startTime = 'invalid'
  for (const preview of [move, cancel]) await assert.rejects(preview(), { code: 'plan_required', status: 409 })
})

test('series preview, creation and replay keep the journal transaction receiver', async () => {
  class Host {
    #saved
    scope = 'series'
    get actor() { return 'owner' }
    clock = clock
    storage = memoryStorage(catalog())
    async transaction(readOnly, work) {
      if (readOnly) return work({ store: this.storage })
      return this.storage.transaction(tx => work({
        store: { ...tx, joined: true, transaction: run => run(tx) },
        creation: async () => this.#saved,
        saveCreation: async (_, intent, receipt) => { this.#saved = { matches: true, receipt } },
      }))
    }
  }
  const host = new Host()
  const command = { rule, plan, key: 'create' }
  const preview = await executeSeries(host, 'preview', { rule, plan })
  assert.equal(preview.available, true)
  const created = await executeSeries(host, 'create', command)
  assert.deepEqual(await executeSeries(host, 'create', command), created)
  assert.equal(host.storage.inspect().claims.size, rule.count)
})
