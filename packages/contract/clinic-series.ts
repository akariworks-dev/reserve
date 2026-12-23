import assert from 'node:assert/strict'
import { listen } from './clinic-http.ts'

// Run the same HTTP journey against the default clinic and the restored PG clinic.
export async function checkClinicSeries(app?: (clock: () => number) => Parameters<typeof listen>[0]) {
  let now = Date.parse('2032-03-18T09:00Z')
  const server = await listen(
    app?.(() => now),
    () => now,
  )
  try {
    const calendar = await server.request('/?mode=series')
    const other = await server.request('/?mode=series')
    const request = (path: string, method?: string) => server.request(path, calendar.cookie, method)
    type Page = Awaited<ReturnType<typeof request>>
    const preview = (session: Page) => {
      const slot = session.html.match(/name="slot" value="([^"]+)"><b>09:00/)?.[1]
      assert.ok(slot, 'Missing 09:00 slot')
      return '/series/preview?count=4&interval=1&slot=' + slot
    }
    function command(response: Page) {
      assert.equal(response.status, 200)
      const action = response.html.match(/action="(\/series\/apply\/[^"]+)"/)
      assert.ok(action, response.html.match(/<h1>(.*?)<\/h1>/)?.[1])
      return action[1]
    }
    assert.equal((await request(preview(calendar).replace('count=4', 'count=100'))).status, 400)
    const first = await request(preview(calendar))
    assert.equal(first.html.match(/09:00<\/b>/g)?.length, 4)
    const create = command(first)
    const rival = command(await server.request(preview(other), other.cookie))
    assert.equal((await server.request(create, other.cookie, 'POST')).status, 404)
    assert.equal((await request(create.replace('/series/apply/', '/book/'), 'POST')).status, 404)
    const book = () => request(create, 'POST')
    const [a, b] = await Promise.all([book(), book()])
    assert.equal(a.status, 303)
    assert.ok(a.location)
    assert.match(a.location, /^\/series\/[a-f0-9-]{36}$/)
    assert.equal(b.location, a.location)
    const path = a.location
    assert.ok((await request('/series')).html.includes(path))
    assert.equal((await server.request(path, other.cookie)).status, 404)
    assert.ok(!(await server.request('/series', other.cookie)).html.includes(path))
    const rejected = await server.request(rival, other.cookie, 'POST')
    assert.equal(rejected.status, 409)
    assert.match(rejected.html, /Problem dotyczy wizyty nr 1\./)
    const conflict = await server.request(preview(other), other.cookie)
    assert.match(conflict.html, /Niedostępny/)
    assert.doesNotMatch(conflict.html, /series\/apply/)
    assert.doesNotMatch((await server.request('/', other.cookie)).html, /09:00 – 10:00/)

    const apply = async (query: string) => {
      const target = command(await request(path + query))
      const result = await request(target, 'POST')
      assert.equal(result.location, path)
      assert.equal((await request(target, 'POST')).location, path)
    }
    const stale = command(await request(path + '?op=cancel&from=0'))
    await apply('?op=singleMove&index=1&day=2032-03-26&time=12:00')
    assert.equal((await request(stale, 'POST')).status, 409)
    await apply('?op=singleCancel&index=2')
    await apply('?op=move&from=0&time=10:30')
    const moved = await request(path)
    assert.equal(moved.html.match(/10:30<\/b>/g)?.length, 2)
    assert.match(moved.html, /12:00<\/b>.*Termin indywidualny/s)
    assert.match((await server.request('/', other.cookie)).html, /09:00 – 10:00/)
    await apply('?op=cancel&from=3')
    const final = await request(path)
    assert.equal(final.html.match(/>Anulowana</g)?.length, 2)
    assert.match(final.html, /Termin indywidualny/)
    now += 1800000
    assert.equal((await request(path)).status, 404)
    assert.equal((await book()).status, 404)
  } finally {
    await server.close()
  }
}
