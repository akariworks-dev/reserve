/// <reference path="../temporal.d.ts" />
import assert from 'node:assert/strict'
import type { Schedule } from '@akariworks/reserve/storage'
import test from 'node:test'
import { createReservationEngine } from '@akariworks/reserve/adapter'
import { memoryStorage } from '@akariworks/reserve-testing'
import { calendarContext, resolveResourceDay } from '../engine/dist/domain/schedule.js'
import { combineDayKeyAndTime, getDayKeyInTimezone } from '../engine/dist/utilities/timezoneUtils.js'
import { catalog, visits } from './fixtures.ts'

const date = '2027-10-31'
const zone = 'Europe/Warsaw'
const shift = { startTime: '02:15', endTime: '02:45' }
const schedules: Schedule[] = [
  { scheduleType: 'manual', manualSlots: [{ date, ...shift }] },
  { scheduleType: 'recurring', recurringSlots: [{ day: 'sun', ...shift }] },
]

for (const schedule of schedules) {
  test(schedule.scheduleType + ' uses both ends of the repeated hour in Warsaw', () => {
    const [window] = resolveResourceDay([schedule], date, calendarContext(zone)).windows
    assert.equal(new Date(window.start).toISOString(), '2027-10-31T00:15:00.000Z')
    assert.equal(new Date(window.end).toISOString(), '2027-10-31T01:45:00.000Z')
    assert.equal((window.end - window.start) / 60000, 90)
  })
}

test('one active exception closes all shifts through its last UTC date', () => {
  const exception = { date: '2027-10-30T00:00:00Z', endDate: '2027-10-31T23:00:00Z' }
  const closed = { ...schedules[1], id: 'closed', exceptions: [exception] }
  const day = (date: string, schedule: Schedule) => resolveResourceDay([...schedules, schedule], date, calendarContext(zone))
  assert.deepEqual(day(date, closed), { constrained: true, scheduleId: 'closed', exception, windows: [] })
  assert.equal(day(date, { ...closed, active: false }).windows.length, 1)
  assert.equal(day('2027-11-01', closed).exception, undefined)
})

test('turning clocks back never opens an empty or reversed shift', () => {
  for (const endTime of ['02:10', '02:15']) {
    const schedule: Schedule = { scheduleType: 'manual', manualSlots: [{ date, startTime: '02:15', endTime }] }
    assert.deepEqual(resolveResourceDay([schedule], date, calendarContext(zone)).windows, [])
  }
})

test('wall clock resolution handles western zones and half-hour transitions', () => {
  for (const [day, local, tz, early, late] of [
    ['2027-11-07', '01:15', 'America/New_York', '2027-11-07T05:15Z', '2027-11-07T06:15Z'],
    ['2027-04-04', '01:45', 'Australia/Lord_Howe', '2027-04-03T14:45Z', '2027-04-03T15:15Z'],
    [date, '01:45', zone, '2027-10-30T23:45Z', '2027-10-30T23:45Z'],
    [date, '03:15', zone, '2027-10-31T02:15Z', '2027-10-31T02:15Z'],
  ]) {
    assert.equal(combineDayKeyAndTime(day, local, tz, 'earlier').getTime(), Date.parse(early))
    assert.equal(combineDayKeyAndTime(day, local, tz, 'later').getTime(), Date.parse(late))
  }
})

test('spring shift still spans one real hour and gap times keep the original resolution', () => {
  const day = '2027-03-28'
  const [window] = resolveResourceDay([{
    scheduleType: 'manual', manualSlots: [{ date: day, startTime: '01:30', endTime: '03:30' }],
  }], day, calendarContext(zone)).windows
  assert.equal((window.end - window.start) / 60000, 60)
  for (const occurrence of ['earlier', 'later'] as const) {
    assert.equal(combineDayKeyAndTime(day, '02:15', zone, occurrence).toISOString(), '2027-03-28T01:15:00.000Z')
  }
})

test('search, planning and writes distinguish both 02:15 starts', async () => {
  const seed = catalog(1)
  seed.resources[0].schedules = [schedules[0]]
  seed.services[0].duration = 15
  const api = createReservationEngine({
    storage: memoryStorage(seed), timezone: zone, actor: 'customer', clock: () => Date.parse('2027-10-01T00:00Z'),
  })
  const input = {
    range: { from: date, to: '2027-11-01' }, resources: { anyOf: ['staff0'] }, serviceId: 'visit',
  }
  const slots = await api.availability.search(input)
  assert.equal(slots.length, 6)
  assert.equal(slots[0].startTime, '2027-10-31T00:15:00.000Z')
  assert.equal(slots[4].startTime, '2027-10-31T01:15:00.000Z')
  assert.equal(slots.at(-1)!.endTime, '2027-10-31T01:45:00.000Z')
  const request = {
    range: input.range,
    steps: [{ id: 'visit', serviceId: input.serviceId, resources: input.resources }],
  }
  const plans = await api.availability.findPlans(request)
  assert.deepEqual(plans.map(p => p.startTime), slots.map(s => s.startTime))
  assert.deepEqual(await api.availability.findPlans({ ...request, projection: 'starts' }), plans)
  for (const { plan } of plans) assert.equal((await api.availability.evaluate({ plan })).available, true)
  const [summary] = await api.availability.search({ ...input, projection: 'summary' })
  assert.equal(summary.slotCount, slots.length)
  await api.bookings.create({ key: 'first', plan: visits([
    { service: 'visit', resource: 'staff0', startTime: date + 'T02:15:00+02:00' },
  ]) })
  const check = (offset: string) => api.availability.check({
    serviceId: 'visit', resourceIds: ['staff0'], startTime: date + 'T02:15:00' + offset,
  })
  assert.equal((await check('+02:00')).available, false)
  assert.equal((await check('+01:00')).available, true)
})

test('search and planning include the last hour before a skipped midnight', async () => {
  const seed = catalog(1)
  seed.services[1].duration = 30
  seed.resources[0].schedules = [{
    scheduleType: 'manual',
    manualSlots: [
      { date: '2025-09-06', startTime: '23:00', endTime: '23:30' },
      { date: '2025-09-07', startTime: '00:00', endTime: '02:00' },
    ],
  }]
  const api = createReservationEngine({
    storage: memoryStorage(seed), timezone: 'America/Santiago', actor: 'customer',
    clock: () => Date.parse('2025-09-01T00:00Z'),
  })
  const requirement = { serviceId: 'other', resources: { anyOf: ['staff0'] } }
  const range = { from: '2025-09-06', to: '2025-09-07' }
  const [offer] = await api.availability.search({ range, ...requirement })
  assert.equal(offer.startTime, '2025-09-07T03:00:00.000Z')
  await api.bookings.create({ key: 'late', plan: offer.plan })
  assert.deepEqual(await api.availability.search({ range, ...requirement }), [])
  assert.deepEqual(await api.availability.findPlans({
    range, steps: [{ id: 'visit', ...requirement }], projection: 'starts',
  }), [])
  const [next] = await api.availability.search({
    ...requirement, range: { from: range.to, to: '2025-09-08' },
  })
  assert.equal(next.startTime, '2025-09-07T04:00:00.000Z')
})

test('a skipped midnight never opens a shift on the preceding local date', () => {
  const day = '2025-09-07'
  const [window] = resolveResourceDay([{
    scheduleType: 'manual', manualSlots: [{ date: day, startTime: '00:15', endTime: '02:00' }],
  }], day, calendarContext('America/Santiago')).windows
  assert.equal(new Date(window.start).toISOString(), '2025-09-07T04:15:00.000Z')
})

test('a calendar date skipped entirely produces no shifts or duplicate starts', () => {
  const day = '2011-12-30'
  const zone = 'Pacific/Apia'
  assert.equal(combineDayKeyAndTime(day, '00:00', zone).getTime(),
    combineDayKeyAndTime('2011-12-31', '00:00', zone).getTime())
  assert.deepEqual(resolveResourceDay([{
    scheduleType: 'manual', manualSlots: [{ date: day, startTime: '09:00', endTime: '17:00' }],
  }], day, calendarContext(zone)).windows, [])
})

test('New York spring gap keeps the existing schedule boundary for either fold', () => {
  const day = '2027-03-14'
  const zone = 'America/New_York'
  for (const fold of ['earlier', 'later'] as const) {
    assert.equal(combineDayKeyAndTime(day, '02:15', zone, fold).toISOString(), '2027-03-14T06:15:00.000Z')
  }
  const [window] = resolveResourceDay([{
    scheduleType: 'manual', manualSlots: [{ date: day, startTime: '02:15', endTime: '03:45' }],
  }], day, calendarContext(zone)).windows
  assert.equal((window.end - window.start) / 60000, 90)
})

test('replaying the same fall visit with its UTC timestamp preserves the journal receipt', async () => {
  const seed = catalog(1)
  seed.resources[0].schedules = [schedules[0]]
  seed.services[0].duration = 15
  const storage = memoryStorage(seed)
  const api = createReservationEngine({
    storage, timezone: zone, actor: 'customer', clock: () => Date.parse('2027-10-01T00:00Z'),
  })
  const book = (startTime: string) => api.bookings.create({
    key: 'fall', plan: visits([{ service: 'visit', resource: 'staff0', startTime }]),
  })
  const saved = await book('2027-10-31T02:15:00+02:00')
  assert.deepEqual(await book('2027-10-31T00:15:00.000Z'), saved)
  await assert.rejects(book('2027-10-31T02:15:00+01:00'), { code: 'key_reused' })
  assert.equal(storage.inspect().events.length, 1)
})

test('UTC day keys agree with Temporal across midnight and extended years', () => {
  for (const ms of [-8640000000000000, -1, 0, 1, 8640000000000000]) {
    const expected = Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO('UTC').toPlainDate()
    assert.equal(getDayKeyInTimezone(new Date(ms), 'UTC'), expected.toString())
  }
})

test('one snapshot keeps earlier and later occurrences separate across resources', () => {
  const calendar = calendarContext(zone)
  const window = (startTime: string, endTime: string) => resolveResourceDay([{
    scheduleType: 'manual', manualSlots: [{ date, startTime, endTime }],
  }], date, calendar).windows[0]
  const end = window('01:00', '02:30').end
  const start = window('02:30', '03:00').start
  assert.equal(end - start, 3600000)
})

test('indexed manual dates preserve UTC fields, gaps, split shifts and exceptions', () => {
  const calendar = calendarContext('America/New_York', { from: '2032-01-01', to: '2032-01-15' })
  const manualSlots = Array.from({ length: 60 }, (_, i) => ({
    date: new Date(Date.UTC(2032, 0, i + 1)).toISOString(), startTime: '09:00', endTime: '12:00',
  }))
  const schedule: Schedule = {
    scheduleType: 'manual',
    manualSlots: [
      ...manualSlots.filter(slot => !slot.date.startsWith('2032-01-12')),
      { date: '2032-01-10', startTime: '13:00', endTime: '17:00' },
    ],
    exceptions: [{ date: '2032-01-11' }],
  }
  for (const day of ['01', '02', '03', '04', '05', '06', '07', '08', '09']) {
    assert.equal(resolveResourceDay([schedule], '2032-01-' + day, calendar).windows.length, 1)
  }
  assert.deepEqual(resolveResourceDay([schedule], '2032-01-10', calendar).windows, [
    { start: Date.parse('2032-01-10T14:00Z'), end: Date.parse('2032-01-10T17:00Z') },
    { start: Date.parse('2032-01-10T18:00Z'), end: Date.parse('2032-01-10T22:00Z') },
  ])
  assert.deepEqual(resolveResourceDay([schedule], '2032-01-11', calendar).windows, [])
  assert.deepEqual(resolveResourceDay([schedule], '2032-01-12', calendar).windows, [])
  assert.equal(resolveResourceDay([schedule], '2032-01-15', calendar).windows.length, 1)
  assert.deepEqual(resolveResourceDay([schedule], '2032-03-01', calendar).windows, [])
})
