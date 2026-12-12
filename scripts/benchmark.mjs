/** Run against a disposable PostgreSQL cluster after pnpm build. Creates a
 * fresh database named reserve_bench_<random> and leaves it for inspection. */
import { postgresAdapter } from '@payloadcms/db-postgres'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'
import { buildConfig, createLocalReq, getPayload } from 'payload'

import { payloadReserve } from '../dist/index.js'

if (!process.env.RESERVE_BENCH_URL)
  throw Error('Set RESERVE_BENCH_URL to a disposable PostgreSQL cluster')
const url = new URL(process.env.RESERVE_BENCH_URL)
const database = 'reserve_bench_' + randomBytes(8).toString('hex')
// Use the exact driver installed with the repository's Payload adapter.
const { Client } = createRequire(import.meta.resolve('@payloadcms/db-postgres'))('pg')
const client = new Client({ connectionString: url.href })
await client.connect()
try {
  await client.query('CREATE DATABASE ' + database)
} finally {
  await client.end()
}
url.pathname = '/' + database
const indexed = process.env.RESERVE_BENCH_BASELINE !== '1'
const config = await buildConfig({
  collections: [{ slug: 'users', auth: true, fields: [] }],
  db: postgresAdapter({ pool: { connectionString: url.href }, push: true }),
  plugins: [
    payloadReserve({
      allowGuestBooking: true,
      collectionOverrides: {
        reservations: {
          fields: ({ defaultFields }) => {
            if (indexed) return defaultFields
            for (const field of defaultFields) {
              if (['startTime', 'endTime', 'resource'].includes(field.name)) field.index = false
              if (field.name === 'items')
                for (const item of field.fields) {
                  if (item.name === 'resource') item.index = false
                }
            }
            return defaultFields
          },
        },
      },
      outbox: {},
      reservationVersioning: 'optional',
      slotHolds: { enabled: true, multiStage: true },
    }),
  ],
  secret: randomBytes(32).toString('hex'),
  typescript: { autoGenerate: false },
})
const payload = await getPayload({ config })
try {
  const { pool } = payload.db
  const { id: service } = await payload.create({
    collection: 'services',
    data: { name: 'Visit', duration: 60, durationType: 'fixed' },
  })
  const rooms = []
  const date = '2037-01-05'
  for (let i = 0; i < 32; i++) {
    const { id: resource } = await payload.create({
      collection: 'resources',
      data: { name: 'Room ' + i, quantity: 1 },
    })
    rooms.push(resource)
    await payload.create({
      collection: 'schedules',
      data: {
        name: 'Office',
        resource,
        scheduleType: 'recurring',
        recurringSlots: [{ day: 'mon', startTime: '08:00', endTime: '17:00' }],
      },
    })
  }
  const slots = payload.config.endpoints.find((e) => e.path === '/reserve/slots')
  const book = payload.config.endpoints.find((e) => e.path === '/reserve/book')
  async function run(endpoint, input) {
    const req = await createLocalReq({}, payload)
    Object.assign(req, {
      json: () => Promise.resolve(input),
      url: 'http://localhost/?' + new URLSearchParams(input),
    })
    const start = performance.now()
    const res = await endpoint.handler(req)
    const result = await res.json()
    return { ms: performance.now() - start, result, status: res.status }
  }
  function stats(rows) {
    const times = rows.map((r) => r.ms).sort((a, b) => a - b)
    const quantile = (q) => Number(times[Math.ceil(q * times.length) - 1].toFixed(2))
    return { p50: quantile(0.5), p95: quantile(0.95) }
  }
  let previous = 0
  for (const [i, n] of [10000, 100000, 1000000].entries()) {
    const start = performance.now()
    await pool.query(
      `
     INSERT INTO reservations (service_id,resource_id,start_time,end_time,status,guest_count)
     SELECT $1, ($2::int[])[1+(g%32)], t, t+interval '1 hour', 'confirmed', 1
     FROM (SELECT g,timestamptz '2020-01-01 00:00Z' + (g/32) * interval '1 hour' AS t
           FROM generate_series($3::int,$4::int) g) seed`,
      [service, rooms, previous, n - 1],
    )
    previous = n
    await pool.query('ANALYZE reservations')
    const seedMs = Math.round(performance.now() - start)
    const read = (resource) => run(slots, { date, resource, service })
    const write = (resource) =>
      run(book, {
        resource,
        service,
        startTime: date + 'T' + ['09', '11', '13'][i] + ':00:00Z',
        guest: { name: 'Example', phone: '+12025550129' },
      })
    const warm = await read(rooms[0])
    assert.equal(warm.status, 200)
    assert.ok(warm.result.slots.length > 0)
    const reads = [],
      writes = []
    for (let j = 0; j < rooms.length; j += 4) {
      const batch = rooms.slice(j, j + 4)
      reads.push(...(await Promise.all(batch.map(read))))
      writes.push(...(await Promise.all(batch.map(write))))
    }
    assert.ok(reads.every((r) => r.status === 200 && r.result.slots.length > 0))
    assert.ok(writes.every((r) => r.status === 201))
    console.log(
      JSON.stringify({
        database,
        indexed,
        history: n,
        seedMs,
        clients: 4,
        samplesPerRoute: 32,
        slotsMs: stats(reads),
        bookingMs: stats(writes),
      }),
    )
  }
} finally {
  await payload.destroy()
}
// Payload 3.86 keeps its reconnect client checked out after destroy().
process.exit(0)
