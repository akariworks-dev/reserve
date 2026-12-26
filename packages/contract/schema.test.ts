import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { is } from 'effect/Schema'
import { Ajv2020 as Ajv } from 'ajv/dist/2020.js'
import type { Settings } from '@akariworks/reserve'
import type { CalendarRequirement, Constraints } from '@akariworks/reserve/extensions'
import { createReserveFactory } from '@akariworks/reserve/adapter'
import type { Change } from '@akariworks/reserve-contracts'
import type { SeriesApi } from '@akariworks/reserve-contracts/series'
import type { EntryChange } from '@akariworks/reserve-contracts/waitlist'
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
type CommandMatches = Check<
  | Same<typeof commands.change.Type, Change>
  | Same<typeof commands.entryChange.Type, EntryChange>
  | Same<typeof commands.seriesRef.Type, Parameters<SeriesApi['get']>[0]>
  | Same<typeof commands.seriesRange.Type, Parameters<SeriesApi['previewCancellation']>[0]>
  | Same<typeof commands.previewMove.Type, Parameters<SeriesApi['previewMove']>[0]>
>
type ProviderMatches = Check<
  {
    [K in keyof typeof providers]: Same<(typeof providers)[K]['Type'], Guarded<(typeof guards)[K]>>
  }[keyof typeof providers]
>

test('command documents accept wire examples and reject extra fields and invalid values', () => {
  const seriesId = crypto.randomUUID()
  const ajv = new Ajv()
  const cases = {
    change: [{ id: 'a', revision: 1, key: 'k' }, { revision: 2 ** 53 }],
    entryChange: [{ entryId: 'a', revision: 1, key: 'k' }, { key: 'a\0b' }],
    seriesRef: [{ seriesId }, { seriesId: 'other' }],
    seriesRange: [{ seriesId }, { fromIndex: 100 }],
    previewMove: [{ seriesId, shift: { time: '09:00' } }, { shift: { time: '09:00', typo: 1 } }],
  } satisfies Record<keyof typeof commands, [object, object]>
  for (const [name, [input, patch]] of Object.entries(cases)) {
    const file = new URL('../contracts/dist/commands/' + name + '.schema.json', import.meta.url)
    const validate = ajv.compile(JSON.parse(readFileSync(file, 'utf8')))
    assert.equal(validate(input), true, name)
    assert.equal(validate({ ...input, ...patch }), false, name)
    assert.equal(validate({ ...input, owner: 'other' }), false, name)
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
  for (const code of ['', 'a\0b', '😀'.repeat(65)]) {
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
