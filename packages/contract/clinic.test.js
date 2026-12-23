import { clinicClock, listen, offer } from './clinic-http.ts'
import test from 'node:test'
import assert from 'node:assert/strict'

test('clinic books both visits once, isolates customers and releases both slots on cancellation', async (t) => {
  const server = await listen()
  t.after(server.close)
  async function session() {
    const { html, cookie } = await server.request('/')
    assert.match(html, /09:00 – 10:00/)
    return {
      choice: offer(html),
      request: (path, method = 'GET') => server.request(path, cookie, method),
    }
  }
  const customer = await session()
  const other = await session()
  const book = () => customer.request(customer.choice, 'POST')
  const result = await book()
  assert.equal(result.status, 303)
  const url = result.location
  assert.equal((await book()).location, url)
  assert.equal((await other.request(url)).status, 404)
  assert.equal((await other.request(other.choice, 'POST')).status, 409)
  const html = (await customer.request(url)).html
  assert.match(html, /Rezerwacja potwierdzona/)
  assert.match(html, /09:30 · Badanie USG/)
  assert.doesNotMatch((await customer.request('/')).html, /09:00 – 10:00/)
  const cancel = html.match(/action="(\/cancel\/[^"]+)"/)[1]
  assert.equal((await customer.request(cancel, 'POST')).status, 303)
  assert.match((await customer.request(url)).html, /Rezerwacja anulowana/)
  assert.equal((await other.request(other.choice, 'POST')).status, 303)
})

test('clinic sessions expire after 30 minutes and previously issued forms stop working', async (t) => {
  let now = clinicClock()
  const server = await listen(undefined, () => now)
  t.after(server.close)
  const { cookie, html } = await server.request('/')
  const choice = offer(html)
  const { location } = await server.request(choice, cookie, 'POST')
  assert.match(location, /^\/visit\//)
  now += 1800000 - 1
  assert.equal((await server.request(location, cookie)).status, 200)
  now++
  assert.equal((await server.request(location, cookie)).status, 404)
  assert.equal((await server.request(choice, cookie, 'POST')).status, 404)
})

test('clinic retains only the most recent 256 offers per browser session', async (t) => {
  const server = await listen()
  t.after(server.close)
  const first = await server.request('/')
  let latest
  for (let i = 0; i < 18; i++) latest = await server.request('/', first.cookie)
  assert.equal((await server.request(offer(first.html), first.cookie, 'POST')).status, 404)
  assert.equal((await server.request(offer(latest.html), first.cookie, 'POST')).status, 303)
})

test('moving a confirmed visit preserves ownership, releases the old slot and fences stale forms', async (t) => {
  const server = await listen()
  t.after(server.close)
  const { cookie, html } = await server.request('/')
  const ask = (path, method) => server.request(path, cookie, method)
  const other = await server.request('/')
  const book = offer(html)
  const { location } = await ask(book, 'POST')
  const view = await ask(location)
  const change = view.html.match(/href="(\/change\/[^"]+)"/)[1]
  const cancel = view.html.match(/action="(\/cancel\/[^"]+)"/)[1]
  assert.equal((await server.request(change, other.cookie)).status, 404)
  const calendar = await ask(change)
  assert.doesNotMatch(calendar.html, /09:00 – 10:00/)
  const move = offer(calendar.html, '10:30', 'move')
  const stale = offer(calendar.html, '12:00', 'move')
  assert.equal((await server.request(move, other.cookie, 'POST')).status, 404)
  assert.equal((await ask(move.replace('/move/', '/book/'), 'POST')).status, 404)
  assert.equal((await ask(book.replace('/book/', '/move/'), 'POST')).status, 404)
  const conflict = offer(calendar.html, '13:30', 'move')
  assert.equal((await server.request(offer(other.html, '13:30'), other.cookie, 'POST')).status, 303)
  assert.equal((await ask(conflict, 'POST')).status, 409)
  assert.match((await ask(location)).html, /09:00 · Konsultacja/)
  for (const result of await Promise.all([ask(move, 'POST'), ask(move, 'POST')])) {
    assert.equal(result.location, location)
  }
  assert.equal((await ask(stale, 'POST')).status, 409)
  assert.equal((await ask(cancel, 'POST')).status, 409)
  const moved = await ask(location)
  assert.match(moved.html, /10:30 · Konsultacja/)
  assert.match(moved.html, /11:00 · Badanie USG/)
  const available = await server.request('/', other.cookie)
  assert.match(available.html, /09:00 – 10:00/)
  assert.doesNotMatch(available.html, /10:30 – 11:30/)
  const latest = moved.html.match(/action="(\/cancel\/[^"]+)"/)[1]
  assert.equal((await ask(latest, 'POST')).location, location)
  assert.equal((await ask(change)).status, 409)
  assert.doesNotMatch((await ask(location)).html, /Zmień termin/)
})

test('private probes expose only aggregate metrics and fail closed on a database outage', async (t) => {
  const { operationsServer } = await import('../examples/clinic/operations.js')
  const { once } = await import('node:events')
  let down = false
  const pool = {
    async query() {
      if (down) throw Error('private database error')
      return { rows: [], rowCount: 0 }
    },
  }
  const app = {
    async diagnostics() {
      await pool.query()
      return {
        writes: { committed: 4, failed: 1 },
        planner: { candidates: 77, evaluations: 20, budgetExceeded: 1 },
        outcomes: { 'bookings.reschedule.success': { count: 2, totalMs: 125 } },
        queue: {
          pending: 2,
          due: 1,
          leased: 0,
          retrying: 0,
          blocked: 1,
          dead: 0,
          oldestDueMs: 3500,
        },
        pool: { total: 4, waiting: 0, idle: 3 },
        actor: 'private user',
      }
    },
  }
  const server = operationsServer(pool, app, { errors: 1, lastSuccess: 123000 })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise((resolve) => server.close(resolve)))
  const get = (path) => fetch('http://127.0.0.1:' + server.address().port + path)
  assert.equal((await get('/readyz')).status, 200)
  assert.equal((await get('/')).status, 404)
  const metrics = await get('/metrics')
  assert.equal(metrics.headers.get('set-cookie'), null)
  const text = await metrics.text()
  assert.match(text, /clinic_writes_total\{outcome="failed"\} 1/)
  assert.match(text, /clinic_oldest_due_seconds 3.5/)
  assert.match(text, /clinic_planner_candidates_total 77/)
  assert.match(text, /clinic_planner_evaluations_total 20/)
  assert.match(text, /clinic_planner_budget_exceeded_total 1/)
  assert.match(
    text,
    /clinic_operation_duration_seconds_sum\{operation="bookings.reschedule",outcome="success"\} 0.125/,
  )
  assert.doesNotMatch(text, /private|undefined|NaN/)
  down = true
  assert.equal((await get('/livez')).status, 200)
  for (const path of ['/readyz', '/metrics']) {
    const response = await get(path)
    assert.equal(response.status, 503)
    assert.equal(await response.text(), 'unavailable\n')
  }
})

test('the patient portal refuses to start without a TLS certificate and private key', async () => {
  const { patientTLS, patientPortal } = await import('../examples/clinic/patients.js')
  for (const env of [{}, { RESERVE_CLINIC_TLS_KEY: 'key' }, { RESERVE_CLINIC_TLS_CERT: 'cert' }])
    assert.throws(() => patientTLS(env), /RESERVE_CLINIC_TLS_CERT/)
  assert.throws(() => patientPortal({}, {}), /HTTPS/)
})

test('clinic series share capacity, preserve exceptions across DST and fence stale offers', async () => {
  const { checkClinicSeries } = await import('./clinic-series.ts')
  await checkClinicSeries()
})
