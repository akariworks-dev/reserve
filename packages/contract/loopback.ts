import assert from 'node:assert/strict'
import type { Payload, PayloadRequest } from 'payload'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { reservationPlugin } from '@akariworks/reserve-payload'
import { createReserveClient } from '@akariworks/reserve-sdk'

export async function loopback<T>(
  payload: Payload,
  scope: string,
  layout: 'indexed' | 'embedded',
  serialize: boolean,
  measure: (api: ReturnType<typeof createReserveClient>, baseURL: string) => Promise<T>,
  plugin = reservationPlugin,
) {
  const config = plugin({
    serialize, layout,
    authorize: () => ({ scope, principal: 'benchmark' }),
  })({ db: payload.config.db, secret: payload.secret })
  assert(Array.isArray(config.endpoints))
  const handlers = new Map(config.endpoints.map(e => ['/api' + e.path, e.handler]))
  const server = createServer(async (req, res) => {
    try {
      const handle = handlers.get(req.url ?? '')
      if (!handle) {
        res.writeHead(404).end()
        return
      }
      const parts: Buffer[] = []
      for await (const part of req) parts.push(part)
      const headers = new Headers()
      for (let i = 0; i < req.rawHeaders.length; i += 2) headers.append(req.rawHeaders[i], req.rawHeaders[i + 1])
      const response = await handle({
        payload, headers,
        json: async () => JSON.parse(Buffer.concat(parts).toString()),
      } as PayloadRequest)
      res.writeHead(response.status, Object.fromEntries(response.headers))
      res.end(await response.text())
    } catch (e) {
      console.error(e)
      res.writeHead(500).end()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    assert(address && typeof address !== 'string')
    const baseURL = 'http://127.0.0.1:' + address.port + '/api'
    return await measure(createReserveClient({ baseURL }), baseURL)
  } finally {
    server.close()
    await once(server, 'close')
  }
}
