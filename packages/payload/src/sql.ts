import { collectionNames, reservationCollections } from './collections.js'
import { session } from './request.js'
import type { Payload, PayloadRequest } from 'payload'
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

type Collection = Payload['collections'][string]['config']
type ReadKind = 'resources' | 'services' | 'claims' | 'allocations'

export const hasHooks = (config: Collection) => Object.values(config.hooks ?? {}).some(list => list?.length)

const defaults = collectionNames()
const fields = new Map(reservationCollections().map(c => [
  c.slug, new Map(c.fields.flatMap(f => 'name' in f ? [[f.name, f.type] as const] : [])),
]))
const systemFields = new Set(['id', 'createdAt', 'updatedAt', 'createdBy', 'updatedBy'])

// Hooks can inspect siblings and change expiry. Check the live configuration
// before each read, including fields added by host plugins.
function standard(config: Collection, kind: ReadKind) {
  if (hasHooks(config) || config.defaultSort || config.timestamps === false || config.trash || config.versions?.drafts ||
      ('select' in config && config.select)) return false
  const expected = fields.get(defaults[kind])
  if (!expected) return false
  let matched = 0
  for (const field of config.fields) {
    if (!('name' in field) || field.type === 'ui' || field.localized || field.hidden ||
        field.virtual || field.hooks?.afterRead?.length) return false
    if (systemFields.has(field.name)) continue
    if (expected.get(field.name) !== field.type) return false
    matched++
  }
  return matched === expected.size
}

export function scopedReads(payload: Payload, scope: string, names: ReturnType<typeof collectionNames>,
  req: PayloadRequest | undefined, expected: PayloadRequest['transactionID']) {
  return async (kind: ReadKind) => {
    const db = payload.db
    const slug = names[kind]
    if (!(db.name === 'postgres' || db.name === 'sqlite') || !db.drizzle ||
        !standard(payload.collections[slug].config, kind)) return
    const table = collectionTable(db, slug)
    if (!table) return
    const ops = await drizzle(db)
    // Never switch to the pool if the original request session has expired.
    const tx = req ? await session(payload, req, expected) : undefined
    function select<K extends string>(columns: Record<K, typeof table.id>, ...filters: Parameters<typeof ops.and>) {
      const where = ops.and(ops.eq(table.scope, scope), ...filters)
      const order = ops.desc(table.createdAt)
      if (!tx) return db.drizzle.select(columns).from(table).orderBy(order).where(where)
      // PostgreSQL and SQLite expose incompatible builder overloads.
      return 'execute' in tx
        ? tx.select(columns).from(table).orderBy(order).where(where)
        : tx.select(columns).from(table).orderBy(order).where(where)
    }
    return { table, ops, select }
  }
}

export type ScopedReads = ReturnType<typeof scopedReads>
