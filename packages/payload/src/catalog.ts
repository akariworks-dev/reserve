import { ValidationError, type Payload } from 'payload'
import { randomUUID } from 'node:crypto'
import { ReservationError } from '@akariworks/reserve'
import type { Catalog, Transaction } from '@akariworks/reserve/storage'
import { identity, type Doc, type Layout, type LocalRows, type Request, type TransactionID } from './local.js'
import { session } from './request.js'
import { collectionTable, drizzle } from './sql.js'

type CatalogDoc<K extends keyof Catalog> = Doc<Catalog[K][number]> & { ref: string; layout: Layout }

// Read the actual locked version on the request connection. A preceding
// Local API lookup could go stale while waiting for a concurrent editor.
async function lockCatalogRows<K extends keyof Catalog>(payload: Payload, req: Request, expected: TransactionID,
  slug: string, scope: string, layout: Layout, ids: string[], exclusive: boolean, readBody: boolean) {
  const db = payload.db
  const table = collectionTable(db, slug)
  if (!table) throw new ReservationError('catalog_lock_unavailable', 503)
  const { and, eq, inArray } = await drizzle(db)
  const tx = await session(payload, req, expected)
  const where = and(eq(table.scope, scope), inArray(table.ref, ids))
  const columns = { ref: table.ref, layout: table.layout, ...(readBody && { body: table.body }) }
  // PostgreSQL writers use the same primary-key order as catalog edits.
  // SQLite takes a write lock and returns the rows in a single batch.
  const rows = 'execute' in tx
    ? await tx.select(columns).from(table).where(where).orderBy(table.id).for(exclusive ? 'update' : 'share')
    : await tx.update(table).set({ bookingLock: randomUUID() }).where(where).returning(columns)
  if (rows.some(row => row.layout !== layout)) throw new ReservationError('layout_mismatch', 503)
  const locked = new Map<string, Catalog[K][number]>(rows.map(row => [row.ref, row.body]))
  if (ids.some(id => !locked.has(id))) throw new ReservationError('unknown_resource_or_service', 404)
  if (rows.length !== ids.length) throw new ReservationError('catalog_changed', 409)
  return locked
}

type CatalogStorage = Pick<Transaction,
  'services' | 'resources' | 'lock' | 'replaceSchedules' | 'updateCatalog' | 'insertCatalog'
>

export function catalogStorage(rows: LocalRows): CatalogStorage {
  const { payload, req, expected, scope, layout, names, read, find, one, update, create } = rows
  async function catalog<K extends keyof Catalog>(kind: K, ids: string[]) {
    const direct = await read(kind)
    const docs = direct
      ? await direct.select({ ref: direct.table.ref, layout: direct.table.layout, body: direct.table.body },
          direct.ops.inArray(direct.table.ref, ids))
      : await find<CatalogDoc<K>>(names[kind], { ref: { in: ids } })
    if (docs.some(doc => doc.layout !== layout)) throw new ReservationError('layout_mismatch', 503)
    return new Map<string, Catalog[K][number]>(docs.map(doc => [doc.ref, doc.body]))
  }
  return {
    services: ids => catalog('services', ids),
    resources: ids => catalog('resources', ids),
    async lock(resources, services, editing = false) {
      // Always acquire resources before services, on the same connection.
      const readBody = !editing && resources.length > 0 && services.length > 0
      const staff = resources.length ? await lockCatalogRows<'resources'>(payload, req, expected,
        names.resources, scope, layout, resources, true, readBody) : undefined
      const offers = services.length ? await lockCatalogRows<'services'>(payload, req, expected,
        names.services, scope, layout, services, editing, readBody) : undefined
      if (readBody && staff && offers) return { resources: staff, services: offers }
    },
    async replaceSchedules(resourceId, schedules, revision) {
      const row = await one<CatalogDoc<'resources'>>(names.resources, identity(scope, resourceId))
      if (!row || (row.body.scheduleRevision ?? 0) !== revision) {
        throw new ReservationError('stale_schedule', 409)
      }
      const body = { ...row.body, schedules, scheduleRevision: revision + 1 }
      await update(names.resources, row.id, { body })
      return body.scheduleRevision
    },
    async updateCatalog(kind, body) {
      const row = await one<CatalogDoc<typeof kind>>(names[kind], identity(scope, body.id))
      if (!row || row.layout !== layout) throw new ReservationError('catalog_changed', 409)
      await update(names[kind], row.id, { body })
    },
    async insertCatalog(kind, body) {
      const collection = names[kind]
      try {
        await create(collection, { identity: identity(scope, body.id), ref: body.id, layout, body })
      } catch (error) {
        // Both SQL adapters identify unique violations by table and field.
        // Keep hook validation and errors from nested collections intact.
        if (!(error instanceof ValidationError) || error.data.collection !== collection) throw error
        const [field, ...others] = error.data.errors
        if (!field?.tableName || field.path !== 'identity' || others.length) throw error
        throw Object.defineProperty(new ReservationError('catalog_changed', 409), 'cause', { value: error })
      }
    },
  }
}
