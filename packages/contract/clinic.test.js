import { clinicServer } from '../examples/clinic/server.js'
import { once } from 'node:events'
import test from 'node:test'
import assert from 'node:assert/strict'

test('clinic books both visits once, isolates customers and releases both slots on cancellation', async (t) => {
  const server = clinicServer(() => Date.parse('2032-01-02T09:00Z'))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const base = 'http://127.0.0.1:' + server.address().port
  async function session() {
    const response = await fetch(base)
    const cookie = response.headers.get('set-cookie').split(';')[0]
    const html = await response.text()
    assert.match(html, /09:00 – 10:00/)
    return {
      choice: html.match(/action="(\/book\/[^"]+)"/)[1],
      request: (path, method = 'GET') =>
        fetch(base + path, { method, headers: { cookie }, redirect: 'manual' }),
    }
  }
  const customer = await session()
  const other = await session()
  const book = () => customer.request(customer.choice, 'POST')
  const result = await book()
  assert.equal(result.status, 303)
  const url = result.headers.get('location')
  assert.equal((await book()).headers.get('location'), url)
  assert.equal((await other.request(url)).status, 404)
  assert.equal((await other.request(other.choice, 'POST')).status, 409)
  const html = await (await customer.request(url)).text()
  assert.match(html, /Rezerwacja potwierdzona/)
  assert.match(html, /09:30 · Badanie USG/)
  assert.doesNotMatch(await (await customer.request('/')).text(), /09:00 – 10:00/)
  const cancel = html.match(/action="(\/cancel\/[^"]+)"/)[1]
  assert.equal((await customer.request(cancel, 'POST')).status, 303)
  assert.match(await (await customer.request(url)).text(), /Rezerwacja anulowana/)
  assert.equal((await other.request(other.choice, 'POST')).status, 303)
})
