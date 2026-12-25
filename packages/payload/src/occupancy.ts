import type { Payload, PayloadRequest, Where } from 'payload'
import { indexesCapacity, type Busy, type Claim } from '@akariworks/reserve/storage'
import { reservationCollections, collectionNames } from './collections.js'
import { session } from './request.js'
import { collectionTable, drizzle } from './sql.js'

type Collection = Payload['collections'][string]['config']
type Names = ReturnType<typeof collectionNames>
type Allocation = {
  claimRef: string
  resourceRef: string
  low: number
  high: number
  units: number
  expires?: number | null
}

export const hasHooks = (config: Collection) => Object.values(config.hooks ?? {}).some(list => list?.length)

const defaults = collectionNames()
const fields = new Map(reservationCollections().map(c => [
  c.slug, new Map(c.fields.flatMap(f => 'name' in f ? [[f.name, f.type] as const] : [])),
]))
const systemFields = new Set(['id', 'createdAt', 'updatedAt', 'createdBy', 'updatedBy'])

// Hooks can inspect siblings and change expiry. Check the live configuration
// before each read, including fields added by host plugins.
function standard(config: Collection, indexed: boolean) {
  if (hasHooks(config) || config.defaultSort || config.timestamps === false || config.trash || config.versions?.drafts ||
      ('select' in config && config.select)) return false
  const expected = fields.get(indexed ? defaults.allocations : defaults.claims)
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

export function occupancy(payload: Payload, scope: string, layout: 'indexed' | 'embedded', names: Names,
  req: PayloadRequest | undefined, expected: PayloadRequest['transactionID'],
  find: <T>(collection: string, filters: Where) => Promise<T[]>) {
  const indexed = layout === 'indexed'
  const slug = indexed ? names.allocations : names.claims
  return async function busy(ids: string[], from: number, to: number, now: number, exclude?: string | Set<string>): Promise<Busy[]> {
    const db = payload.db
    // Large series must not exhaust the database's bind parameter limit.
    const largeSet = indexed && exclude instanceof Set && exclude.size > 100
    const table = !largeSet && (db.name === 'postgres' || db.name === 'sqlite') && db.drizzle &&
      standard(payload.collections[slug].config, indexed) && collectionTable(db, slug)
    const excluded = (id: string) => exclude instanceof Set ? exclude.has(id) : id === exclude
    const overlaps = { low: { less_than: to }, high: { greater_than: from } }
    let claims: { body: Claim }[]
    if (table) {
      const { and, eq, gt, lt, or, isNull, inArray, notInArray, ne, desc } = await drizzle(db)
      // A joined reader must see uncommitted changes on its original session.
      const tx = req ? await session(payload, req, expected) : undefined
      const window = and(eq(table.scope, scope), lt(table.low, to), gt(table.high, from))
      function select<T extends Record<string, typeof table.id>>(columns: T) {
        const order = desc(table.createdAt)
        if (!tx) return db.drizzle.select(columns).from(table).orderBy(order)
        // Narrow the incompatible PostgreSQL and SQLite builder overloads.
        return 'execute' in tx
          ? tx.select(columns).from(table).orderBy(order)
          : tx.select(columns).from(table).orderBy(order)
      }
      if (indexed) {
        let keep
        if (typeof exclude === 'string') keep = ne(table.claimRef, exclude)
        else if (exclude?.size) keep = notInArray(table.claimRef, [...exclude])
        return select({
          resource: table.resourceRef, blockedStart: table.low, blockedEnd: table.high,
          units: table.units, expiresAt: table.expires,
        }).where(and(window, inArray(table.resourceRef, ids),
          or(isNull(table.expires), gt(table.expires, now)), keep))
      }
      claims = await select({ body: table.body }).where(window)
    } else if (indexed) {
      const rows = await find<Allocation>(slug, { ...overlaps, resourceRef: { in: ids } })
      return rows.values()
        .filter(r => !excluded(r.claimRef) && (r.expires == null || r.expires > now))
        .map(r => ({ resource: r.resourceRef, blockedStart: r.low, blockedEnd: r.high, units: r.units, expiresAt: r.expires }))
        .toArray()
    } else {
      claims = await find(slug, overlaps)
    }
    const requested = new Set(ids)
    const result: Busy[] = []
    for (const { body } of claims) {
      if (excluded(body.id) || !indexesCapacity(body) || !(body.expiresAt === null || body.expiresAt > now)) continue
      for (const { resource, blockedStart, blockedEnd, units } of body.lines) {
        if (requested.has(resource) && blockedStart < to && blockedEnd > from) {
          result.push({ resource, blockedStart, blockedEnd, units, expiresAt: body.expiresAt })
        }
      }
    }
    return result
  }
}
