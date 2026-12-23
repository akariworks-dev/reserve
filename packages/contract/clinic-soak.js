// Exercise the clinic's actual HTTP pages, multi-command checkout and durable worker.
import assert from 'node:assert/strict'
import { Pool } from 'pg'
import { postgresClinic, provisionClinic } from '../examples/clinic/postgres.js'
import { clinicClock, listen, offer } from './clinic-http.ts'

const url = new URL(process.env.RESERVE_TEST_PG || 'about:blank')
assert.ok(
  ['postgres:', 'postgresql:'].includes(url.protocol) &&
    url.hostname === '127.0.0.1' &&
    url.pathname === '/reserve_contract' &&
    !url.search,
  'Use an empty local reserve_contract database',
)
const windows = Number(process.env.RESERVE_WINDOWS ?? 8)
const seconds = Number(process.env.RESERVE_WINDOW_SECONDS ?? 60)
for (const n of [windows, seconds]) assert.ok(Number.isSafeInteger(n) && n > 0)
const pool = new Pool({ connectionString: url.href, max: 8 })
const start = performance.now()
const clock = () => clinicClock() + Math.floor(performance.now() - start)
const clients = ['09:00', '10:30', '12:00', '13:30'].map((time) => ({ time }))
let cycles = 0
let http
try {
  const {
    rows: [{ empty }],
  } = await pool.query(
    "SELECT to_regnamespace('clinic') IS NULL AND to_regnamespace('reserve_core') IS NULL AS empty",
  )
  assert.ok(empty, 'Start with a fresh disposable database')
  await provisionClinic(pool)
  const clinic = postgresClinic(pool, clock)
  http = await listen(clinic, clock)
  for (let window = 0; window <= windows; window++) {
    const samples = { search: [], book: [], view: [], cancel: [] }
    const begin = performance.now()
    const end = begin + (window ? seconds : Math.min(seconds, 5)) * 1000
    async function cycle(customer) {
      async function request(action, path, method = 'GET') {
        const before = performance.now()
        const res = await http.request(path, customer.cookie, method)
        samples[action].push(performance.now() - before)
        assert.equal(res.status, method === 'POST' ? 303 : 200, action)
        return res
      }
      const page = await request('search', '/')
      customer.cookie = page.cookie
      const book = await request('book', offer(page.html, customer.time), 'POST')
      assert.match(book.location, /^\/visit\//)
      const view = await request('view', book.location)
      assert.match(view.html, /Rezerwacja potwierdzona/)
      const cancel = view.html.match(/action="(\/cancel\/[^"]+)"/)[1]
      assert.equal((await request('cancel', cancel, 'POST')).location, book.location)
      cycles++
    }
    do {
      const results = await Promise.allSettled(clients.map(cycle))
      const failure = results.find((r) => r.status === 'rejected')
      if (failure) throw failure.reason
      // Only one revision per booking is eligible in each poll.
      for (let revision = 1; revision <= 4; revision++) {
        const report = await clinic.drain()
        assert.deepEqual(report.failures, [])
        assert.equal(report.delivered, clients.length)
      }
    } while (performance.now() < end)
    if (!window) continue
    const elapsedMs = performance.now() - begin
    const stats = await clinic.diagnostics()
    assert.equal(stats.queue.pending, 0)
    assert.equal(stats.writes.failed, 0)
    for (const [action, values] of Object.entries(samples)) {
      values.sort((a, b) => a - b)
      const q = (p) => values[Math.ceil(p * values.length) - 1]
      console.log(
        'CLINIC_HTTP',
        JSON.stringify({
          window,
          elapsedMs,
          clients: clients.length,
          action,
          count: values.length,
          p50ms: q(0.5),
          p95ms: q(0.95),
          p99ms: q(0.99),
        }),
      )
    }
  }
  for (const [table, expected] of Object.entries({
    'clinic.orders': cycles,
    'clinic.inbox': cycles * 4,
    'reserve_core.claims': cycles,
    'reserve_core.commands': cycles * 4,
    'reserve_core.events': cycles * 4,
    'reserve_core.allocations': 0,
  })) {
    const {
      rows: [{ n }],
    } = await pool.query('SELECT count(*)::int AS n FROM ' + table)
    assert.equal(n, expected, table)
  }
  const {
    rows: [{ n }],
  } = await pool.query(
    "SELECT count(*)::int AS n FROM clinic.orders WHERE status='cancelled' AND revision=4",
  )
  assert.equal(n, cycles)
  const stats = await clinic.diagnostics()
  assert.equal(stats.writes.committed, cycles * 2)
  assert.equal(stats.outcomes['delivery.delivered'].count, cycles * 4)
  console.log('CLINIC_VERIFIED', JSON.stringify({ cycles, ...stats }))
} finally {
  await http?.close()
  await pool.end()
}
