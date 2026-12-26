import { randomUUID } from 'node:crypto'
import { mkdirSync, existsSync } from 'node:fs'
import { buildConfig, getPayload } from 'payload'
import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { createPayloadStorage, reservationPlugin } from '@akariworks/reserve-payload'
import { configureSeries } from '../../contract/payload-series.js'
import { configureWaitlist } from '../../contract/payload-waitlist.js'
import assert from 'node:assert/strict'

export async function disk(mode, id = randomUUID(), reopen = false) {
  assert(['wal', 'delete'].includes(mode))
  assert.match(id, /^[a-f0-9-]{36}$/)
  mkdirSync('run', { recursive: true })
  const file = 'run/' + id + '.db'
  assert.equal(existsSync(file), reopen)
  const config = await buildConfig({
    secret: id,
    typescript: { autoGenerate: false },
    collections: [
      { slug: 'users', auth: true, fields: [] },
      ...configureSeries('indexed').collections,
      ...configureWaitlist('indexed').collections,
    ],
    db: sqliteAdapter({
      client: { url: 'file:' + file },
      wal: mode === 'wal' ? { synchronous: 'FULL' } : false,
      transactionOptions: {},
      push: !reopen,
    }),
    plugins: [reservationPlugin({ serialize: true, layout: 'indexed', authorize: () => null })],
  })
  const payload = await getPayload({ config })
  const client = payload.db.client
  const info = {
    mode,
    node: process.version,
    sqlite: (await client.execute('select sqlite_version() ver')).rows[0].ver,
  }
  // libSQL detaches its handle after every transaction. Inspect multiple handles.
  for (let i = 0; i < 3; i++) {
    const tx = await client.transaction('deferred')
    try {
      info.journal = (await tx.execute('PRAGMA journal_mode')).rows[0].journal_mode
      info.sync = (await tx.execute('PRAGMA synchronous')).rows[0].synchronous
      assert.equal(info.journal, mode)
      assert.equal(info.sync, 2)
    } finally {
      await tx.rollback()
    }
  }
  return {
    payload,
    info,
    stores: {
      [mode]: (scope) =>
        createPayloadStorage(payload, { scope, layout: 'indexed', serialize: true }),
    },
    async close() {
      await payload.destroy()
    },
  }
}
