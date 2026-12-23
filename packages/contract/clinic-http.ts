import { once } from 'node:events'
import assert from 'node:assert/strict'
import { clinicServer } from '../examples/clinic/server.js'

export const clinicClock = () => Date.parse('2032-01-02T09:00Z')

export async function listen(app?: Parameters<typeof clinicServer>[1], clock = clinicClock) {
  const server = clinicServer(clock, app)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const base = 'http://127.0.0.1:' + address.port
  return {
    close: () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
    async request(path: string, cookie?: string, method = 'GET') {
      const response = await fetch(base + path, {
        method,
        headers: cookie ? { cookie } : {},
        redirect: 'manual',
        signal: AbortSignal.timeout(30000),
      })
      return {
        status: response.status,
        html: await response.text(),
        cookie: response.headers.get('set-cookie')?.split(';')[0] ?? cookie,
        location: response.headers.get('location'),
      }
    },
  }
}

export function offer(html: string, time = '09:00', action = 'book') {
  const offers = html.matchAll(/action="(\/(?:book|move)\/[^"]+)"><button><b>(\d\d:\d\d)/g)
  const match = Array.from(offers).find(
    (row) => row[2] === time && row[1].startsWith('/' + action + '/'),
  )
  assert.ok(match, 'Missing clinic offer at ' + time)
  return match[1]
}
