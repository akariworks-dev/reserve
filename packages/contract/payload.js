import { randomUUID } from 'node:crypto'
import { buildConfig, getPayload } from 'payload'
import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { reservationPlugin } from '@reserve/payload'

export async function start() {
  const config = await buildConfig({
    secret: randomUUID(),
    collections: [{ slug: 'users', auth: true, fields: [] }],
    typescript: { autoGenerate: false },
    db: sqliteAdapter({ client: { url: 'file::memory:?cache=shared' }, transactionOptions: {}, push: true }),
    plugins: [reservationPlugin({
      serialize: true,
      authorize: req => req.user ? { scope: 'alpha', actor: String(req.user.id) } : null,
    })],
  })
  return getPayload({ config })
}
