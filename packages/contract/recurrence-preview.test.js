import test from 'node:test'
import assert from 'node:assert/strict'
import { previewSeries } from '@akariworks/reserve-recurrence'

const rule = {
  first: '2027-03-21', time: '09:00', timeZone: 'Europe/Warsaw', frequency: 'weekly', count: 3,
}

test('weekly visits retain local time across DST', () => {
  assert.deepEqual(previewSeries(rule).map(row => row.startTime), [
    '2027-03-21T08:00:00.000Z', '2027-03-28T07:00:00.000Z', '2027-04-04T07:00:00.000Z',
  ])
})

test('a gap needs an explicit exception and never renumbers following visits', () => {
  const gap = { ...rule, time: '02:30' }
  assert.throws(() => previewSeries(gap), /invalid local start 2027-03-28/)
  assert.deepEqual(previewSeries({ ...gap, exclude: ['2027-03-28'] }), [
    { index: 0, day: '2027-03-21', startTime: '2027-03-21T01:30:00.000Z' },
    { index: 2, day: '2027-04-04', startTime: '2027-04-04T00:30:00.000Z' },
  ])
})

test('fold selects a single instant including half-hour transitions', () => {
  for (const [timeZone, first, time, minutes] of [
    ['Europe/Warsaw', '2027-10-31', '02:30', 60],
    ['Australia/Lord_Howe', '2027-04-04', '01:45', 30],
  ]) {
    const input = { ...rule, timeZone, first, time, count: 1 }
    const instant = fold => Date.parse(previewSeries({ ...input, fold })[0].startTime)
    assert.equal(instant('later') - instant('earlier'), minutes * 60000)
  }
})

test('daily intervals cross leap day and reject skipped civil dates', () => {
  const daily = { ...rule, frequency: 'daily', first: '2028-02-27', interval: 2 }
  assert.deepEqual(previewSeries(daily).map(row => row.day), ['2028-02-27', '2028-02-29', '2028-03-02'])
  assert.throws(() => previewSeries({ ...daily, timeZone: 'Pacific/Apia', first: '2011-12-28' }), /2011-12-30/)
})

test('invalid, unbounded and ambiguous rules fail before returning any result', () => {
  for (const patch of [
    { first: '2027-02-29' }, { first: '9999-12-31' }, { time: '24:00' }, { timeZone: 'Mars' },
    { frequency: 'monthly' }, { interval: 0 }, { interval: 0.5 }, { count: 0 }, { count: 101 },
    { count: 54 }, { fold: 'both' }, { exclude: [rule.first, rule.first] },
    { exclude: ['2027-03-22'] }, { count: 1, exclude: [rule.first] },
  ]) assert.throws(() => previewSeries({ ...rule, ...patch }), RangeError)
})

test('date errors retain original indices and never return expanded UTC years', () => {
  const gap = { ...rule, first: '2027-03-14', time: '02:30', exclude: ['2027-03-21'] }
  assert.throws(() => previewSeries(gap), { occurrence: 2, message: 'invalid local start 2027-03-28' })
  const edge = { ...rule, count: 1, first: '9999-12-31', timeZone: 'America/New_York' }
  assert.throws(() => previewSeries({ ...edge, time: '23:30' }), { occurrence: 0, message: 'date overflow' })
  assert.equal(previewSeries(edge)[0].startTime, '9999-12-31T14:00:00.000Z')
  assert.throws(() => previewSeries({ ...edge, count: 2 }), { occurrence: 1, message: 'date overflow' })
})
