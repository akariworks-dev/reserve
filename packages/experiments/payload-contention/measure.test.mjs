import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { Pool } from 'pg'
import { instrument, measure, now } from './bin/measure.mjs'
import { attributeLocks } from './bin/locks.mjs'
import { plan, key } from './bin/plan.mjs'

// Real pg-pool scheduling with a client that cannot open a socket.
class TestClient extends EventEmitter {
  processID = 57
  _queryable = true
  connect(callback) {
    queueMicrotask(callback)
  }
  end(callback) {
    queueMicrotask(callback)
  }
  async query(sql) {
    return typeof sql === 'string' ? sql : sql.text
  }
}

test('two borrowers in the same tick share one warm connection', async () => {
  const pool = new Pool({ Client: TestClient, max: 1, idleTimeoutMillis: 0 })
  try {
    instrument(pool)
    const warm = await pool.connect()
    warm.release()
    const rows = [{ id: '1-0' }, { id: '1-1' }]
    const start = now()
    await Promise.all(
      rows.map((row) =>
        measure(
          row,
          async () => {
            const client = await pool.connect()
            try {
              await client.query('BEGIN')
              const text = 'SELECT pg_advisory_xact_lock($1)'
              const values = ['["pilot","scope","waitlist","journal"]']
              const query = Object.freeze({ text, values })
              assert.equal(await client.query(query), '/*pilot:' + row.id + ':journal*/ ' + text)
              await client.query('SELECT staff FROM resources FOR UPDATE')
              await client.query('COMMIT')
            } finally {
              client.release()
            }
          },
          start,
          start,
        ),
      ),
    )
    const [a, b] = rows
    assert.equal(a.pid, b.pid)
    assert.equal(a.saturated, false)
    assert.equal(a.untilRelease, 0)
    assert.equal(b.saturated, true)
    assert(b.untilRelease > 0 && b.untilRelease <= b.pool)
    for (const row of rows) {
      assert.deepEqual(row.calls, { begin: 1, journal: 1, resource: 1, commit: 1 })
      assert.equal(row.sql, 4)
      assert(row.lease >= row.covered)
    }
  } finally {
    await pool.end()
  }
})

test('lock attribution counts acquisitions once and checks the session and duration', async () => {
  const samples = () => [
    { type: 'meta' },
    { type: 'wave', rows: [{ id: '1-2', pid: 57, calls: { resource: 1 }, ms: { resource: 32 } }] },
    { type: 'end' },
  ]
  const line = (id, ms, pid = 57, action = 'acquired') =>
    JSON.stringify({
      application_name: id === 'check' ? 'pilot-setup' : 'pilot-worker',
      pid,
      statement: '/*pilot:' + id + ':' + (id === 'check' ? 'journal' : 'resource') + '*/ SELECT',
      message: 'process ' + pid + ' ' + action + ' ShareLock on transaction 1 after ' + ms + ' ms',
    })
  const raw = samples(),
    check = line('check', 45)
  await attributeLocks(raw, [
    check,
    line('1-2', 10, 57, 'still waiting for'),
    line('1-2', 12),
    line('1-2', 16),
  ])
  assert.deepEqual(
    raw[1].rows[0].waits.map((v) => v.ms),
    [12, 16],
  )
  assert.equal(raw[2].loggedWaits, 2)
  await assert.rejects(attributeLocks(samples(), []), /controlled lock/)
  await assert.rejects(attributeLocks(samples(), [check, line('1-2', 14, 58)]), /attribution/)
  await assert.rejects(attributeLocks(samples(), [check, line('1-2', 40)]), /exceeds query time/)
})

test('the adapter and pool comparisons balance position within each block', () => {
  for (const [size, rounds, count] of [
    [2, 32, 28],
    ['compare', 24, 25],
  ]) {
    const positions = new Map()
    for (let round = 0; round < rounds; round++) {
      const tasks = plan(size, round)
      assert.equal(new Set(tasks.map(key)).size, count)
      const block = ({ test, mode }) => (size === 'compare' ? test : test + '/' + mode)
      for (const variants of Map.groupBy(tasks, block).values()) {
        for (const [pos, variant] of variants.entries()) {
          const id = key(variant)
          if (!positions.has(id)) positions.set(id, new Array(variants.length).fill(0))
          positions.get(id)[pos]++
        }
      }
    }
    assert.equal(positions.size, count)
    for (const values of positions.values()) {
      assert(values.every((n) => n === rounds / values.length))
    }
  }
})
