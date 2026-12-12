import type { MigrateUpArgs as PgArgs } from '@payloadcms/db-postgres'
import type { MigrateUpArgs as SQLiteArgs } from '@payloadcms/db-sqlite'
import type { Payload } from 'payload'

import { mongooseAdapter } from '@payloadcms/db-mongodb'
import { postgresAdapter, sql } from '@payloadcms/db-postgres'
import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildConfig, createLocalReq, getPayload } from 'payload'
import { expect, test, vi } from 'vitest'

import * as mongo from '../migrations/mongodb.js'
import * as pg from '../migrations/postgres.js'
import * as sqlite from '../migrations/sqlite.js'
import { payloadReserve } from '../src/plugin.js'
import { testDbUri } from './helpers/testDbUri.js'

const pgURL = process.env.PG_URL
const usingSQLite = !pgURL && Boolean(process.env.SQLITE)
const namespace = 'upgrade_' + randomUUID().replaceAll('-', '')
const guest = { name: 'Guest', phone: '+12025550129' }
const startTime = '2037-01-05T10:00:00.000Z'

async function open(legacy: boolean, url: string) {
  const config = await buildConfig({
    collections: [{ slug: 'users', auth: true, fields: [] }],
    db: pgURL
      ? postgresAdapter({ pool: { connectionString: pgURL }, push: legacy, schemaName: namespace })
      : usingSQLite
        ? sqliteAdapter({ client: { url }, push: legacy, transactionOptions: {} })
        : mongooseAdapter({ ensureIndexes: legacy, url }),
    plugins: [
      payloadReserve({
        allowGuestBooking: true,
        slotHolds: { enabled: true },
        // Reconstruct the preceding physical schema without new lock or index declarations.
        collectionOverrides: legacy
          ? {
              reservations: {
                fields: ({ defaultFields }) => {
                  for (const field of defaultFields) {
                    if (!('name' in field)) {
                      continue
                    }
                    if (
                      (field.type === 'date' && ['endTime', 'startTime'].includes(field.name)) ||
                      (field.type === 'relationship' && field.name === 'resource')
                    ) {
                      delete field.index
                    }
                    if (field.type === 'array' && field.name === 'items') {
                      for (const item of field.fields) {
                        if (item.type === 'relationship' && item.name === 'resource') {
                          delete item.index
                        }
                      }
                    }
                  }
                  return defaultFields
                },
              },
              services: {
                fields: ({ defaultFields }) =>
                  defaultFields.filter(
                    (field) => !('name' in field) || field.name !== 'bookingLock',
                  ),
              },
            }
          : {},
      }),
    ],
    secret: namespace,
    typescript: { autoGenerate: false },
  })
  return getPayload({ config, key: namespace + String(legacy) })
}

async function migration(payload: Payload) {
  const req = await createLocalReq({}, payload)
  if (pgURL) {
    const db = payload.db.drizzle as unknown as PgArgs['db']
    await db.transaction((tx) => pg.up({ db: tx as unknown as PgArgs['db'], payload, req }))
    await pg.down()
  } else if (usingSQLite) {
    const db = payload.db.drizzle as unknown as SQLiteArgs['db']
    await db.transaction((tx) => sqlite.up({ db: tx as unknown as SQLiteArgs['db'], payload, req }))
    await sqlite.down()
  } else {
    await mongo.up({ payload, req })
    await mongo.down()
  }
}

async function indexes(payload: Payload) {
  if (pgURL) {
    const db = payload.db.drizzle as unknown as PgArgs['db']
    const result = await db.execute(
      sql`SELECT indexname FROM pg_indexes WHERE schemaname=${namespace}`,
    )
    return result.rows.map((row) => String(row.indexname))
  }
  if (usingSQLite) {
    const db = payload.db.drizzle as unknown as SQLiteArgs['db']
    const rows = await db.all<{ name: string }>(
      sql`SELECT name FROM sqlite_master WHERE type='index'`,
    )
    return rows.map((row) => row.name)
  }
  return (await payload.db.collections.reservations.collection.indexes()).map((index) => index.name)
}

test('migrate a populated schema twice, preserve data and block writes without a transaction', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'reserve-upgrade-'))
  const replica = pgURL || usingSQLite ? null : await testDbUri(namespace)
  const url = replica?.uri ?? 'file:' + join(dir, 'test.sqlite')
  let payload: Payload | undefined
  try {
    payload = await open(true, url)
    const service = (
      await payload.create({ collection: 'services', data: { name: 'Legacy visit', duration: 60 } })
    ).id
    const resource = (
      await payload.create({ collection: 'resources', data: { name: 'Legacy room', quantity: 1 } })
    ).id
    const data = { guest, resource, service, startTime }
    const before = await payload.create({
      collection: 'reservations',
      context: { skipReservationHooks: true },
      data: { ...data, endTime: '2037-01-05T11:00:00.000Z' },
    })
    const expected = replica
      ? ['resource_1', 'startTime_1', 'endTime_1', 'items.resource_1']
      : [
          'reservations_resource_idx',
          'reservations_start_time_idx',
          'reservations_end_time_idx',
          'reservations_items_resource_idx',
        ]
    expect(await indexes(payload)).not.toContain(expected[1])
    await migration(payload)
    await migration(payload)
    expect(await indexes(payload)).toEqual(expect.arrayContaining(expected))
    await payload.destroy()
    payload = await open(false, url)
    const current = await payload.findByID({ id: before.id, collection: 'reservations', depth: 0 })
    expect(current).toMatchObject({ resource, service, startTime })
    const next = { ...data, startTime: '2037-01-05T12:00:00.000Z' }
    await payload.create({ collection: 'reservations', data: next })
    expect(
      await payload.db.findOne({ collection: 'services', where: { id: { equals: service } } }),
    ).toMatchObject({ bookingLock: expect.any(String) })
    const schedule = await payload.create({
      collection: 'schedules',
      data: {
        name: 'Schedule',
        recurringSlots: [{ day: 'mon', endTime: '17:00', startTime: '08:00' }],
        resource,
        scheduleType: 'recurring',
      },
    })
    const input = { ...data, startTime: '2037-01-05T14:00:00.000Z' }
    await expect(
      payload.create({ collection: 'reservations', data: input, disableTransaction: true }),
    ).rejects.toMatchObject({ status: 503 })
    const begin = vi.spyOn(payload.db, 'beginTransaction').mockResolvedValue(null)
    try {
      for (const path of ['/reserve/book', '/reserve/hold']) {
        const endpoint =
          payload.config.endpoints && payload.config.endpoints.find((e) => e.path === path)
        if (!endpoint) {
          throw Error(path)
        }
        const req = await createLocalReq({}, payload)
        req.json = () => Promise.resolve({ ...input })
        const res = await endpoint.handler(req)
        expect(res.status).toBe(503)
        expect(await res.json()).toEqual({ error: 'transaction_required', retryable: false })
      }
      await expect(
        payload.update({ id: schedule.id, collection: 'schedules', data: { name: 'invalid' } }),
      ).rejects.toMatchObject({ status: 503 })
      await expect(
        payload.delete({ id: schedule.id, collection: 'schedules' }),
      ).rejects.toMatchObject({ status: 503 })
      expect((await payload.findByID({ id: schedule.id, collection: 'schedules' })).name).toBe(
        'Schedule',
      )
      expect((await payload.count({ collection: 'reservations' })).totalDocs).toBe(2)
      expect((await payload.count({ collection: 'reservation-holds' })).totalDocs).toBe(0)
    } finally {
      begin.mockRestore()
    }
  } finally {
    if (pgURL && payload) {
      const db = payload.db.drizzle as unknown as PgArgs['db']
      await db.execute(sql`DROP SCHEMA IF EXISTS ${sql.identifier(namespace)} CASCADE`)
    }
    await payload?.destroy()
    await replica?.stop()
    await rm(dir, { force: true, recursive: true })
  }
}, 30000)
