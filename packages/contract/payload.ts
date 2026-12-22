import { randomUUID } from 'node:crypto'
import { buildConfig, getPayload, type CollectionConfig } from 'payload'
import { postgresAdapter } from '@payloadcms/db-postgres'
import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { reservationPlugin } from '@akariworks/reserve-payload'

export const pg = process.env.RESERVE_TEST_PG
export async function start(extraCollections: CollectionConfig[] = [], scope = 'alpha') {
  if (pg) {
    const url = new URL(pg)
    if (url.hostname !== '127.0.0.1' || url.pathname !== '/reserve_contract') {
      throw Error('Use an isolated local reserve_contract database')
    }
  }
  const config = await buildConfig({
    secret: randomUUID(),
    collections: [{ slug: 'users', auth: true, fields: [] }, ...extraCollections],
    typescript: { autoGenerate: false },
    db: pg ? postgresAdapter({ pool: { connectionString: pg }, push: true }) : sqliteAdapter({ client: { url: 'file::memory:?cache=shared' }, transactionOptions: {}, push: true }),
    plugins: [reservationPlugin({
      serialize: !pg, layout: 'indexed',
      authorize: req => req.user ? { scope, principal: String(req.user.id) } : null,
    })],
  })
  return getPayload({ config })
}
