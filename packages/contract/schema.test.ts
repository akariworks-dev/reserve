import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { is } from 'effect/Schema'
import { Ajv2020 as Ajv } from 'ajv/dist/2020.js'
import type { Settings } from '@akariworks/reserve'
import type { CalendarRequirement, Constraints } from '@akariworks/reserve/extensions'
import { createReserveFactory } from '@akariworks/reserve/adapter'
import {
  id,
  instant,
  normalizePlan,
  type BookingPlan,
  type Change,
  type Check as AvailabilityCheck,
  type Convert,
  type Create,
  type DefinitionRef,
  type Engine,
  type Evaluate,
  type FindPlans,
  type PlanRequirement,
  type StepDependency,
  type Search,
  type MoveInput,
} from '@akariworks/reserve-contracts'
import type { SeriesApi } from '@akariworks/reserve-contracts/series'
import type {
  EntryChange,
  Join,
  StartWindow,
  WaitlistApi,
} from '@akariworks/reserve-contracts/waitlist'
import * as commands from '../schemas/commands.ts'
import * as config from '../schemas/configuration.ts'
import type * as providers from '../schemas/providers.ts'
import type * as guards from '../calendar/responses.js'

// A schema change must match the public options and the private type guards.
type Same<A, B> = [A, keyof A] extends [B, keyof B]
  ? [B, keyof B] extends [A, keyof A]
    ? true
    : false
  : false
type Guarded<F> = F extends (value: unknown) => value is infer T ? T : never
type Check<T extends true> = T
type ConfigMatches = Check<
  | Same<typeof config.settings.Type, Settings>
  | Same<typeof config.constraints.Type, Constraints>
  | Same<typeof config.calendar.Type, CalendarRequirement>
>
// The preview always emits fromIndex. The wire API defaults a missing index to zero.
type BatchInput<K extends 'cancel' | 'reschedule'> = Omit<
  Parameters<SeriesApi[K]>[0],
  'fromIndex'
> & { fromIndex?: number }
type Assignment =
  { autoAssign?: never } | { autoAssign: string; plan: { definition: DefinitionRef } }
type FirstStep = Omit<PlanRequirement, keyof StepDependency>
type PlanQuery = Omit<FindPlans, 'steps'> & { steps?: [FirstStep, ...PlanRequirement[]] }
type CommandMatches = Check<
  | Same<typeof commands.bookingRef.Type, Parameters<Engine['bookings']['get']>[0]>
  | Same<typeof commands.entryRef.Type, Parameters<WaitlistApi['get']>[0]>
  | Same<typeof commands.bookingPlan.Type, BookingPlan>
  | Same<typeof commands.evaluate.Type, Evaluate>
  | Same<typeof commands.check.Type, AvailabilityCheck>
  | Same<typeof commands.search.Type, Search>
  | Same<typeof commands.findPlans.Type, PlanQuery>
  | Same<typeof commands.create.Type, Create & Assignment>
  | Same<typeof commands.previewSeries.Type, Parameters<SeriesApi['preview']>[0] & Assignment>
  | Same<typeof commands.createSeries.Type, Parameters<SeriesApi['create']>[0] & Assignment>
  | Same<typeof commands.convert.Type, Convert>
  | Same<typeof commands.previewReschedule.Type, MoveInput>
  | Same<typeof commands.reschedule.Type, MoveInput & { key: string }>
  | Same<typeof commands.join.Type, Join>
  | Same<typeof commands.change.Type, Change>
  | Same<typeof commands.entryChange.Type, EntryChange>
  | Same<typeof commands.seriesRef.Type, Parameters<SeriesApi['get']>[0]>
  | Same<typeof commands.seriesRange.Type, Parameters<SeriesApi['previewCancellation']>[0]>
  | Same<typeof commands.previewMove.Type, Parameters<SeriesApi['previewMove']>[0]>
  | Same<typeof commands.occurrenceChange.Type, Parameters<SeriesApi['changeOccurrence']>[0]>
  | Same<typeof commands.cancelSeries.Type, BatchInput<'cancel'>>
  | Same<typeof commands.rescheduleSeries.Type, BatchInput<'reschedule'>>
  | Same<typeof commands.startWindow.Type, StartWindow>
>
type ProviderMatches = Check<
  {
    [K in keyof typeof providers]: Same<(typeof providers)[K]['Type'], Guarded<(typeof guards)[K]>>
  }[keyof typeof providers]
>

function document(name: string) {
  // Only findPlans uses a variable-length tuple with a distinct first element.
  const ajv = new Ajv({ strictTuples: name !== 'findPlans' })
  const file = new URL('../contracts/dist/commands/' + name + '.schema.json', import.meta.url)
  return ajv.compile(JSON.parse(readFileSync(file, 'utf8')))
}

test('IDs survive UTF-8 round trips without replacing a lone surrogate', () => {
  const validate = document('bookingRef')
  const accepts = is(commands.bookingRef)
  for (const value of ['\ufffd', 'a😀b', '😀'.repeat(64), 'café', 'cafe\u0301']) {
    assert.equal(id(value), value)
    assert.ok(accepts({ id: value }))
    assert.ok(validate({ id: value }))
  }
  for (const value of ['\ud800', '\udfff', 'a\ud800b', '\ud800-\udfff', '😀\ud800']) {
    assert.throws(() => id(value), { code: 'invalid_input' })
    assert.equal(accepts({ id: value }), false)
    assert.equal(validate({ id: value }), false)
  }
})

test('command documents accept wire examples and reject extra fields and invalid values', () => {
  const seriesId = crypto.randomUUID()
  const shift = { time: '09:00' }
  const batch = { seriesId, key: 'k', revision: 1 }
  const target = { index: 1, revision: 1 }
  const startTime = '2032-02-29T09:00Z'
  const step = { id: 's', serviceId: 'v', startTime, resourceIds: ['r'] }
  const plan = { steps: [step] }
  const ref = { id: 'a', revision: 1 }
  const change = { ...ref, key: 'k' }
  const range = { from: '2032-01-05', to: '2032-01-06' }
  const visit = { serviceId: 'v', resources: { anyOf: ['r'] } }
  const rule = { ...shift, first: '2032-01-05', timeZone: 'UTC', frequency: 'weekly', count: 2 }
  const cases = {
    bookingRef: [{ id: 'a' }, { id: '' }],
    entryRef: [{ entryId: 'a' }, { entryId: null }],
    previewSeries: [{ rule, plan }, { sameAssignee: false }],
    createSeries: [{ key: 'k', rule, plan }, { rule: { ...rule, count: 101 } }],
    check: [{ serviceId: 'v', startTime, resourceIds: ['r'] }, { resourceIds: [] }],
    search: [{ range, ...visit }, { alternatives: [{ id: 'a', resources: ['r'] }] }],
    findPlans: [{ range, steps: [{ ...visit, id: 's' }] }, { limit: 101 }],
    bookingPlan: [plan, { steps: [{ ...step, resourceIds: ['r', 'r'] }] }],
    create: [{ key: 'k', plan }, { autoAssign: 's' }],
    evaluate: [{ plan }, { excludeReservationId: '' }],
    convert: [change, { plan: null }],
    previewReschedule: [{ ...ref, startTime }, { plan }],
    reschedule: [{ ...change, plan }, { startTime }],
    join: [{ key: 'k', plan }, { plan: { steps: [{ ...step, owner: 'other' }] } }],
    change: [change, { revision: 2 ** 53 }],
    entryChange: [{ entryId: 'a', revision: 1, key: 'k' }, { key: 'a\0b' }],
    seriesRef: [{ seriesId }, { seriesId: 'other' }],
    seriesRange: [{ seriesId }, { fromIndex: 100 }],
    previewMove: [{ seriesId, shift }, { shift: { ...shift, typo: 1 } }],
    occurrenceChange: [{ ...batch, index: 1, bookingRevision: 1, action: 'cancel' }, { startTime }],
    cancelSeries: [{ ...batch, targets: [target] }, { targets: [{ ...target, startTime }] }],
    rescheduleSeries: [
      { ...batch, shift, targets: [{ ...target, startTime }] },
      { targets: [{ ...target, startTime: '2032-01-01T10:00+24:00' }] },
    ],
    startWindow: [
      { from: startTime, to: '2032-03-01T09:00Z', serviceId: 's', resourceIds: ['r'] },
      { resourceIds: ['r', 'r'] },
    ],
  } satisfies Record<keyof typeof commands, [object, object]>
  for (const [name, [input, patch]] of Object.entries(cases)) {
    const validate = document(name)
    assert.equal(validate(input), true, name)
    assert.equal(validate({ ...input, ...patch }), false, name)
    assert.equal(validate({ ...input, owner: 'other' }), false, name)
  }
})

test('waitlist start ranges share service fields and one 88-day horizon', () => {
  const primary = { serviceId: 's', resourceIds: ['r'], from: '2032-02-01T10:00Z', to: '2032-02-01T11:00Z' }
  const first = { from: '2032-01-01T01:00+01:00', to: '2032-01-01T01:30+01:00' }
  const last = { from: '2032-03-28T23:00Z', to: '2032-03-29T00:00Z' }
  const range = { from: primary.to, to: '2032-02-01T12:00Z' }
  const window = document('startWindow')
  const join = document('join')
  const valid = is(commands.join)
  for (const additionalRanges of [[range], [last, range, first], Array(15).fill(range)]) {
    const body = { window: { ...primary, additionalRanges }, key: 'k' }
    assert.ok(window(body.window))
    assert.ok(join(body))
    assert.ok(valid(body))
  }
  for (const additionalRanges of [[], Array(16).fill(range), [{ from: first.from }], [{ ...range, serviceId: 's' }]]) {
    const body = { window: { ...primary, additionalRanges }, key: 'k' }
    assert.ok(!window(body.window))
    assert.ok(!join(body))
  }
  for (const additionalRanges of [
    [], Array(16).fill(range), [{ ...first, to: first.from }], [{ ...last, to: primary.to }],
    [{ ...range, from: '2032-02-31T10:00Z' }], [{ ...last, to: '2032-03-29T00:00:00.001Z' }, first],
  ]) {
    assert.ok(!valid({ window: { ...primary, additionalRanges }, key: 'k' }))
  }
})

test('waitlist start windows require either individual resources or bounded complete sets', () => {
  const base = { serviceId: 's', from: '2032-02-01T10:00Z', to: '2032-02-01T11:00Z' }
  const window = document('startWindow')
  const join = document('join')
  const valid = is(commands.join)
  const ids = Array.from({ length: 101 }, (_, i) => String(i))
  const team = ['staff', 'room']
  for (const resourceSets of [[team], [team, ['staff', 'other']], [ids.slice(0, 16)], ids.slice(0, 100).map(id => [id])]) {
    const body = { window: { ...base, resourceSets }, key: 'k' }
    assert.ok(window(body.window))
    assert.ok(join(body))
    assert.ok(valid(body))
  }
  for (const choice of [{}, { resourceIds: ['staff'], resourceSets: [team] },
    ...[[], [team, team], [['a', 'a']], ['a'], [[]], [ids.slice(0, 17)], ids.map(id => [id])].map(resourceSets => ({ resourceSets }))]) {
    const body = { window: { ...base, ...choice }, key: 'k' }
    assert.ok(!window(body.window))
    assert.ok(!join(body))
    assert.ok(!valid(body))
  }
  // Only runtime validation can compare unordered teams and count the union.
  for (const resourceSets of [[team, [...team].reverse()], ids.slice(1).map(id => [ids[0], id])])
    assert.ok(!valid({ window: { ...base, resourceSets }, key: 'k' }))
})

test('findPlans documents allow dependencies only after the first step', () => {
  const validate = document('findPlans')
  const range = { from: '2032-01-01', to: '2032-01-02' }
  const step = { id: 'a', serviceId: 'v', resources: { anyOf: ['r'] } }
  assert.ok(validate({ range }))
  assert.ok(!validate({ range, steps: [] }))
  for (const dependency of [
    { after: 'a' },
    { parallelWith: 'a' },
    { minGapMinutes: 0 },
    { maxGapMinutes: 0 },
  ]) {
    const next = { ...step, id: 'b', ...dependency }
    assert.ok(!validate({ range, steps: [next, step] }))
    assert.ok(validate({ range, steps: [step, next] }))
  }
})

test('series commands share assignment rules and validate local starts after exclusions', () => {
  const step = { id: 's', serviceId: 'v', resourceIds: ['r'], startTime: '2032-03-27T01:30Z' }
  const plan = { steps: [step], definition: { id: 'd', version: 1 } }
  const rule = {
    first: '2032-03-27',
    time: '02:30',
    timeZone: 'Europe/Warsaw',
    frequency: 'daily',
    count: 2,
  }
  const input = {
    plan,
    autoAssign: 's',
    sameAssignee: true,
    rule: { ...rule, exclude: ['2032-03-28'] },
  }
  for (const name of ['previewSeries', 'createSeries'] as const) {
    const valid = is(commands[name])
    const body = name === 'createSeries' ? { ...input, key: 'k' } : input
    for (const check of [valid, document(name)]) {
      assert.ok(check(body))
      const weekly = { ...rule, frequency: 'weekly' }
      assert.ok(check({ ...body, rule: { ...weekly, interval: 52 } }))
      assert.ok(!check({ ...body, rule: { ...weekly, interval: 53 } }))
      assert.ok(check({ ...body, rule: { ...weekly, count: 53 } }))
      assert.ok(!check({ ...body, rule: { ...weekly, count: 54 } }))
      assert.ok(!check({ ...body, plan: { steps: [step] } }))
      assert.ok(!check({ ...body, rule: { ...rule, exclude: ['2032-03-28', '2032-03-28'] } }))
    }
    assert.ok(!valid({ ...body, rule })) // 02:30 does not exist on March 28.
    assert.ok(!valid({ ...body, rule: { ...rule, interval: 2, exclude: ['2032-03-28'] } }))
    assert.ok(!valid({ ...body, rule: { ...rule, frequency: 'weekly', count: 3, interval: 27 } }))
  }
})

test('availability schemas check real date ranges, alternatives and dependencies', () => {
  const range = { from: '2032-01-01', to: '2032-03-31' }
  const search = is(commands.search)
  const find = is(commands.findPlans)
  const group = { id: 'a', resources: ['r'] }
  const visit = { id: 's', serviceId: 'v', resources: { anyOf: ['r'] } }
  assert.ok(search({ range, serviceId: 'v', alternatives: [group] }))
  assert.ok(!search({ range, serviceId: 'v', alternatives: [group, group] }))
  assert.ok(find({ range })) // An offering can supply the steps.
  for (const to of ['2032-01-01', '2032-02-31', '2032-04-01']) {
    assert.ok(!find({ range: { ...range, to }, steps: [visit] }))
  }
  const next = { ...visit, id: 't', after: 's' }
  assert.ok(find({ range, steps: [visit, next] }))
  for (const steps of [
    [next, visit],
    [visit, visit],
    [visit, { ...next, minGapMinutes: 2, maxGapMinutes: 1 }],
  ]) {
    assert.ok(!find({ range, steps }))
  }
})

test('plan schemas preserve step identity and the resource limit across steps', () => {
  const step = {
    id: 'a',
    serviceId: 's',
    startTime: '2032-01-05T10:00+01:00',
    resourceIds: ['z', 'a'],
  }
  const next = { ...step, id: 'b' }
  const plan = { steps: [step, next] }
  const valid = is(commands.bookingPlan)
  assert.ok(valid(plan))
  assert.ok(!is(commands.create)({ plan, key: 'k', autoAssign: 'a' }))
  assert.ok(
    is(commands.create)({
      plan: { ...plan, definition: { id: 'd', version: 1 } },
      key: 'k',
      autoAssign: 'a',
    }),
  )
  for (const [second, code] of [
    [{ ...next, id: 'a' }, 'duplicate_step'],
    [
      { ...next, resourceIds: Array.from({ length: 15 }, (_, i) => String(i)) },
      'too_many_resources',
    ],
  ] as const) {
    const input = { steps: [step, second] }
    assert.ok(!valid(input))
    assert.throws(() => normalizePlan(input), { code })
  }
})

test('Effect checks calendar dates, every target and elapsed time across offsets', () => {
  const seriesId = crypto.randomUUID()
  const common = { seriesId, key: 'k', revision: 1 }
  const target = { index: 2, revision: 1 }
  const occurrence = { ...common, index: 2, bookingRevision: 1, action: 'reschedule' }
  const valid = is(commands.occurrenceChange)
  for (const startTime of ['2032-02-29T09:00Z', '0000-01-01T00:00Z', '9999-12-31T23:59Z']) {
    assert.ok(valid({ ...occurrence, startTime }))
    const normalized = instant(startTime)
    assert.equal(instant(normalized), normalized)
  }
  for (const startTime of [
    '2032-02-31T12:00Z',
    '1900-02-29T12:00Z',
    '2032-01-06T14:00+30:00',
    '0000-01-01T00:00+01:00',
    '9999-12-31T23:59-01:00',
  ]) {
    assert.ok(!valid({ ...occurrence, startTime }))
    assert.throws(() => instant(startTime), { code: 'invalid_time' })
  }
  const move = { ...common, shift: { time: '12:00' }, fromIndex: 2 }
  for (const index of [1, 2]) {
    const targets = [
      { ...target, index: 3 },
      { ...target, index },
    ]
    assert.equal(is(commands.cancelSeries)({ ...common, fromIndex: 2, targets }), index === 2)
    const moves = targets.map((t) => ({ ...t, startTime: '2032-02-29T09:00Z' }))
    assert.equal(is(commands.rescheduleSeries)({ ...move, targets: moves }), index === 2)
  }
  const input = { serviceId: 's', resourceIds: ['r'], from: '2032-01-01T01:00+01:00' }
  const validWindow = is(commands.startWindow)
  assert.ok(validWindow({ ...input, to: '2032-03-29T00:00Z' }))
  for (const to of ['2032-01-01T00:00Z', '2032-02-31T00:00Z', '2032-03-29T00:00:00.001Z']) {
    assert.ok(!validWindow({ ...input, to }))
  }
})

test('configuration documents reject unknown fields and keep the engine limits', () => {
  const ajv = new Ajv()
  for (const [name, shape] of Object.entries(config)) {
    const file = new URL('../engine/dist/' + name + '.schema.json', import.meta.url)
    const schema = JSON.parse(readFileSync(file, 'utf8'))
    assert.deepEqual(Object.keys(schema.properties), Object.keys(shape.fields))
    ajv.addSchema(schema, name)
    assert.equal(ajv.validate(name, { unknown: true }), false)
  }
  assert.equal(ajv.validate('settings', { pendingMs: null }), false)
  assert.equal(ajv.validate('settings', { slotStepMinutes: 1440 }), true)
  assert.equal(ajv.validate('settings', { slotStepMinutes: 1441 }), false)
  const calendar = { code: 'room', maxAgeMs: 0 }
  assert.equal(ajv.validate('constraints', { requiredCalendars: [calendar] }), true)
  assert.equal(
    ajv.validate('constraints', { requiredCalendars: [{ ...calendar, extra: 1 }] }),
    false,
  )
})

test('calendar requirements preserve identifier limits, JS object checks and plugin paths', () => {
  const at = 'plugins[0].constraints.requiredCalendars[0]'
  const check = (item: CalendarRequirement) =>
    createReserveFactory({
      plugins: [{ name: 'clinic', constraints: { requiredCalendars: [item] } }],
    })
  const valid = is(config.calendar)
  check({ code: '😀'.repeat(64), maxAgeMs: 0 })
  for (const code of ['', 'a\0b', '😀'.repeat(65), 'a\ud800', '\udfff', '\ud800-\udfff']) {
    assert.equal(valid({ code, maxAgeMs: 0 }), false)
    assert.throws(() => check({ code, maxAgeMs: 0 }), { path: at + '.code', code: 'invalid_input' })
  }
  class Calendar {
    code = 'cal'
    maxAgeMs = 0
  }
  assert.throws(() => check(new Calendar()), { path: at, code: 'invalid_input' })
  assert.throws(() => check({ code: 'cal', maxAgeMs: -1 }), {
    path: at + '.maxAgeMs',
    code: 'invalid_calendar_requirement',
  })
})
