// Copied to the pinned legacy checkout in CI so it resolves that release's own Payload 3.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { buildConfig, createLocalReq, getPayload } from 'payload'
import { payloadReserve } from './dist/index.js'

const config = await buildConfig({
  secret: randomUUID(), typescript: { autoGenerate: false },
  collections: [{ slug: 'users', auth: true, fields: [] }],
  db: sqliteAdapter({ client: { url: 'file::memory:?cache=shared' }, transactionOptions: {}, push: true }),
  plugins: [payloadReserve({ allowGuestBooking: true, timezone: 'UTC' })],
})
const payload = await getPayload({ config })
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://127.0.0.1')
    const parts = []
    for await (const part of req) parts.push(part)
    const endpoint = payload.config.endpoints.find(e => '/api' + e.path === url.pathname)
    const local = await createLocalReq({}, payload)
    Object.assign(local, { url: url.href, json: async () => JSON.parse(Buffer.concat(parts).toString()) })
    const response = await endpoint.handler(local)
    res.writeHead(response.status, Object.fromEntries(response.headers))
    res.end(await response.text())
  } catch (e) {
    console.error(e)
    res.writeHead(500).end()
  }
})
try {
  const create = (collection, data) => payload.create({ collection, data, depth: 0 })
  const { id: pool } = await create('resources', { name: 'Pool', quantity: 1 })
  const { id: service } = await create('services', {
    name: 'Visit', duration: 60, durationType: 'fixed', requiredResources: [pool],
  })
  const staff = []
  for (let i = 0; i < 10; i++) {
    const { id: resource } = await create('resources', { name: 'Staff ' + i, quantity: 1 })
    staff.push(resource)
    await create('schedules', {
      name: 'Hours ' + i, resource, scheduleType: 'recurring',
      recurringSlots: ['mon','tue','wed','thu','fri','sat','sun'].map(day =>
        ({ day, startTime: '09:00', endTime: '17:00' })),
    })
  }
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + server.address().port + '/api/reserve/'
  async function run(name, fn) {
    const times = []
    for (let i = 0; i < 110; i++) {
      const t = performance.now()
      await fn(i)
      if (i >= 10) times.push(performance.now() - t)
    }
    times.sort((a,b) => a-b)
    const q = p => +times[p-1].toFixed(2)
    console.log('RESERVE_HTTP', JSON.stringify({
      layout: process.argv[2], name, count: 100, p50ms: q(50), p95ms: q(95), p99ms: q(99),
      rps: +(100000 / times.reduce((a,b) => a + b)).toFixed(1),
    }))
  }
  await run('book', async i => {
    const startTime = new Date(Date.UTC(2032, 0, 5 + Math.floor(i / 5), 9 + i % 5)).toISOString()
    const res = await fetch(base + 'book', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ resource: staff[0], service, startTime, guest: { name: 'Test', phone: '+12025550129' } }),
    })
    const result = await res.json()
    assert.equal(res.status, 201, JSON.stringify(result))
    assert.equal(Date.parse(result.startTime), Date.parse(startTime))
  })
  async function read(resource) {
    const response = await fetch(base + 'slots?' + new URLSearchParams({ resource, service, date: '2032-01-05' }))
    const { slots } = await response.json()
    assert.equal(response.status, 200)
    assert.equal(slots.length, 9)
    assert.equal(Date.parse(slots[0].start), Date.parse('2032-01-05T14:00Z'))
  }
  await run('single', () => read(staff[0]))
  await run('day-slots', async () => {
    for (const resource of staff) await read(resource)
  })
} finally {
  server.close()
  await payload.destroy()
}
