import type { Payload } from 'payload'
import { ReservationError } from '@akariworks/reserve'

export function collectionTable(db: Payload['db'], slug: string) {
  const key = slug.replaceAll('-', '_')
  return db.tables[db.tableNameMap.get(key) ?? key]
}

export function drizzle(db: Payload['db']) {
  if (db.name === 'sqlite') return import('@payloadcms/db-sqlite/drizzle')
  if (db.name === 'postgres') return import('@payloadcms/db-postgres/drizzle')
  throw new ReservationError('catalog_lock_unavailable', 503)
}
