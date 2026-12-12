// Real loopback HTTP, disposable Payload database. Excludes Next.js and TLS.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { createPayloadStorage, reservationPlugin } from '@reserve/payload'
import { createReserveClient } from '@reserve/sdk'
import { catalog, query, stage } from './fixtures.js'
import { start } from './payload.js'

const payload = await start()
async function measure(layout) {
  const storage = createPayloadStorage(payload, { scope: layout, layout, serialize: true })
  await storage.seed(catalog(10))
  const config = reservationPlugin({
    serialize: true, layout,
    authorize: () => ({ scope: layout, actor: 'benchmark' }),
  })({})
  const handlers = new Map(config.endpoints.map(e => ['/api' + e.path, e.handler]))
  const server = createServer(async (req, res) => {
    try {
      const parts = []
      for await (const part of req) parts.push(part)
      const response = await handlers.get(req.url)({
        payload, json: async () => JSON.parse(Buffer.concat(parts).toString()),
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
    const api = createReserveClient({ baseURL: 'http://127.0.0.1:' + server.address().port + '/api' })
    const anyOf = Array.from({ length: 10 }, (_, n) => 'staff' + n)
    const search = (days, projection) => api.availability.search({
      ...query, resources: { anyOf }, projection,
      range: { from: '2032-01-05', to: new Date(Date.UTC(2032, 0, 5 + days)).toISOString().slice(0, 10) },
    })
    async function run(name, count, fn) {
      const times = []
      for (let i = 0; i < count + 10; i++) {
        const start = performance.now()
        await fn(i)
        if (i >= 10) times.push(performance.now() - start)
      }
      times.sort((a,b) => a - b)
      const q = p => +times[Math.ceil(p * count) - 1].toFixed(2)
      console.log('RESERVE_HTTP', JSON.stringify({
        layout, name, count, p50ms: q(.50), p95ms: q(.95), p99ms: q(.99),
        rps: +(count * 1000 / times.reduce((a,b) => a + b)).toFixed(1),
      }))
    }
    await run('book', 100, async i => {
      const day = Math.floor(i / 5)
      const startTime = new Date(Date.UTC(2032, 0, 5 + day, 9 + i % 5)).toISOString()
      const receipt = await api.bookings.create({ key: 'book-' + i, stages: [{ ...stage, startTime }] })
      assert.equal(receipt.status, 'pending')
    })
    await run('single', 100, async () => {
      const slots = await api.availability.search({ ...query, resources: { anyOf: ['staff0'] } })
      assert.equal(slots.length, 9)
      assert.equal(slots[0].startTime, '2032-01-05T14:00:00.000Z')
    })
    await run('day-slots', 100, async () => {
      const slots = await search(1, 'slots')
      assert.equal(slots.length, 90)
      assert.equal(slots[0].startTime, '2032-01-05T14:00:00.000Z')
    })
    await run('month-days', 100, async () => assert.equal((await search(31, 'days')).length, 31))
    await run('month-first', 100, async () => assert.equal((await search(31, 'first')).length, 1))
  } finally {
    server.close()
    await once(server, 'close')
  }
}
try {
  await measure('embedded')
  await measure('indexed')
} finally {
  await payload.destroy()
}
