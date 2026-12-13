import { clinicClock, listen, offer } from './clinic-http.js'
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
