import test from 'node:test'
import assert from 'node:assert/strict'
import { snapshot, cancellationTarget } from './policy.js'

const policy = {
  total: 20000,
  deposit: 5000,
  version: 'v1',
  noticeMinutes: 1440,
  lateRefundBps: 3333,
}
test('snapshot validates minor units, percentage, version and full prepayment', () => {
  assert.equal(snapshot({ ...policy, deposit: undefined }).deposit, 20000)
  for (const field of [
    { deposit: 0 },
    { deposit: 20001 },
    { total: 1e20 },
    { version: ' ' },
    { noticeMinutes: -1 },
    { lateRefundBps: 10001 },
    { deposit: 0.1 },
  ])
    assert.throws(() => snapshot({ ...policy, ...field }))
  assert.equal(
    cancellationTarget(
      {
        ...policy,
        total: Number.MAX_SAFE_INTEGER,
        deposit: Number.MAX_SAFE_INTEGER,
        lateRefundBps: 9999,
      },
      1,
      0,
    ),
    Number((BigInt(Number.MAX_SAFE_INTEGER) * 9999n) / 10000n),
  )
})
for (const [visit, cutoff] of [
  ['2026-03-29T10:00+02:00', '2026-03-28T09:00+01:00'],
  ['2026-10-25T10:00+01:00', '2026-10-24T11:00+02:00'],
])
  test('elapsed 24h across ' + visit, () => {
    const start = Date.parse(visit),
      at = Date.parse(cutoff)
    assert.deepEqual(
      [-1, 0, 1].map((ms) => cancellationTarget(policy, start, at + ms)),
      [5000, 5000, 1666],
    )
  })
