import assert from 'node:assert/strict'
import test from 'node:test'
import { validateCatalog, validateSchedules } from '@akariworks/reserve/admin'
import { createReservationEngine } from '@akariworks/reserve/adapter'
import { memoryStorage } from '@akariworks/reserve-testing'
import { catalog, clock, stage, visits } from './fixtures.js'

test('every flexible stage requires its own end and duplicates never depend on position', async () => {
  const seed = catalog()
  Object.assign(seed.services[1], { durationType: 'flexible', duration: 30 })
  const api = createReservationEngine({ storage: memoryStorage(seed), actor: 'owner', clock })
  const flex = { ...stage, service: 'other', resource: 'staff1', startTime: '2032-01-05T09:15Z' }
  const b = { ...stage, resource: 'staff1' }
  for (const stages of [[stage, flex], [flex, stage]]) {
    await assert.rejects(api.holds.create({ plan: visits(stages), key: 'hold' }), { code: 'invalid_plan' })
  }
  for (const rows of [[stage, stage, b], [b, stage, stage]]) {
    await assert.rejects(api.holds.create({ plan: visits(rows), key: 'hold' }), { code: 'slot_taken' })
  }
  await api.holds.create({ key: 'hold', plan: visits([stage, { ...flex, endTime: '2032-01-05T09:45Z' }]) })
})

test('flexible visits include both duration limits and reject a one-millisecond overrun', async () => {
  const seed = catalog()
  Object.assign(seed.services[0], { durationType: 'flexible', duration: 30 })
  const api = createReservationEngine({ storage: memoryStorage(seed), actor: 'owner', clock, settings: { maxFlexibleDuration: 60 } })
  const check = (ms) => api.availability.check({
    serviceId: 'visit', resourceIds: ['staff0'], startTime: stage.startTime,
    endTime: new Date(Date.parse(stage.startTime) + ms).toISOString(),
  })
  for (const ms of [30 * 60000, 60 * 60000]) assert.ok((await check(ms)).available)
  for (const ms of [30 * 60000 - 1, 60 * 60000 + 1]) await assert.rejects(check(ms), { code: 'invalid_plan' })
})

test('catalog and direct schedule validation reject malformed hours, dates and exceptions', () => {
  const slot = { day: 'mon', startTime: '09:00', endTime: '10:00' }
  for (const schedule of [
    null, { scheduleType: 'holiday' },
    ...[{ day: 'monx' }, { startTime: '9:00' }, { endTime: '24:00' }, { endTime: '09:00' }]
      .map(change => ({ scheduleType: 'recurring', recurringSlots: [{ ...slot, ...change }] })),
    { scheduleType: 'manual', manualSlots: [{ ...slot, date: '2032-02-31' }] },
    { scheduleType: 'manual', exceptions: [{ date: '2032-01-05', endDate: '2032-01-04' }] },
  ]) {
    const seed = catalog()
    seed.resources[0].schedules = [schedule]
    assert.throws(() => validateCatalog(seed), { code: 'invalid_schedule' })
    assert.throws(() => validateSchedules([schedule]), { code: 'invalid_schedule' })
  }
  validateSchedules([{ scheduleType: 'manual', manualSlots: [{ ...slot, date: '2032-01-05T12:00:00Z' }] }])
})
