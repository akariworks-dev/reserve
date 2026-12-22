import { once } from 'node:events'
import { createServer } from 'node:http'
import { reservationPlugin } from '@akariworks/reserve-payload'
import { createReserveClient } from '@akariworks/reserve-sdk'

export async function loopback(payload, scope, layout, serialize, measure, plugin = reservationPlugin) {
  const config = plugin({
    serialize, layout,
    authorize: () => ({ scope, principal: 'benchmark' }),
  })({})
  const handlers = new Map(config.endpoints.map(e => ['/api' + e.path, e.handler]))
  const server = createServer(async (req, res) => {
    try {
      const parts = []
      for await (const part of req) parts.push(part)
      const response = await handlers.get(req.url)({
        payload, headers: new Headers(req.headers), json: async () => JSON.parse(Buffer.concat(parts).toString()),
      })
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
    const baseURL = 'http://127.0.0.1:' + server.address().port + '/api'
    return await measure(createReserveClient({ baseURL }), baseURL)
  } finally {
    server.close()
    await once(server, 'close')
  }
}
