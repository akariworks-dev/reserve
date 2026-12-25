import { ValidationError, type Payload, type PayloadRequest, type Where } from 'payload'
import type { Busy, Catalog, Claim, CommandRecord, DeliveryState, ReservationEvent,
  Schedule, Storage, Transaction } from '@akariworks/reserve/storage'
import { indexesCapacity } from '@akariworks/reserve/storage'
import type { Options } from './index.js'
import type { waitlistJournal } from './waitlist-journal.js'
import { seriesJournal } from './journal.js'
import { type Guard, session, transactions } from './request.js'
import { createHash, randomUUID } from 'node:crypto'
import { ReservationError } from '@akariworks/reserve'

import { collectionNames } from './collections.js'
import { createAdmin, validateCatalog } from '@akariworks/reserve/admin'

type Request = PayloadRequest | undefined
type TransactionID = PayloadRequest['transactionID']
type Layout = NonNullable<Options['layout']>
type WaitlistRows = Parameters<typeof waitlistJournal>[1]
type SeriesRows = Parameters<typeof seriesJournal>[0]
type Writer = Transaction & {
  waitlist(): Promise<WaitlistRows>
  series(actor: string, store: Storage): Promise<ReturnType<typeof seriesJournal>>
}
type Doc<T> = { id: string | number; body: T }
type CatalogDoc<K extends keyof Catalog> = Doc<Catalog[K][number]> & { ref: string; layout: Layout }
type Allocation = { claimRef: string; resourceRef: string; low: number; high: number; units: number; expires?: number | null }
type WaitlistRow = NonNullable<Awaited<ReturnType<WaitlistRows['one']>>>
type SeriesRow = NonNullable<Awaited<ReturnType<SeriesRows['find']>>>

const identity = (...parts: (string | number)[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex')
const equals = (value: string) => ({ equals: value })

function collectionTable(db: Payload['db'], slug: string) {
  const key = slug.replaceAll('-', '_')
  return db.tables[db.tableNameMap.get(key) ?? key]
}

function drizzle(db: Payload['db']) {
  if (db.name === 'sqlite') return import('@payloadcms/db-sqlite/drizzle')
  if (db.name === 'postgres') return import('@payloadcms/db-postgres/drizzle')
  throw new ReservationError('catalog_lock_unavailable', 503)
}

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

type Collection = Payload['collections'][string]['config']
const hasHooks = (config: Collection) => Object.values(config.hooks ?? {}).some(list => list?.length)

// Local API hooks can inspect sibling fields. Keep their original document
// and query shape, including when a host adds nested or rich text fields.
function occupancySelect(config: Collection, fields: Record<string, true>) {
  if (('select' in config && config.select) || hasHooks(config) || config.fields.some(field =>
    ('hooks' in field && field.hooks?.afterRead?.length) || 'fields' in field || 'tabs' in field || 'blocks' in field || field.type === 'richText'
  )) return
  return fields
}

function context(payload: Payload, scope: string, req: Request, layout: Layout,
  names: ReturnType<typeof collectionNames>, expected: TransactionID, checked: Guard): Writer {
  const local = { overrideAccess: true, depth: 0, req }
  async function find<Row>(collection: string, filters: Where, fields?: Record<string, true>, projectedFilters?: Where) {
    const select = fields && occupancySelect(payload.collections[collection].config, fields)
    const { docs } = await payload.find({
      ...local, collection, pagination: false, limit: 0,
      where: { scope: equals(scope), ...filters, ...(select && projectedFilters) },
      ...(select && { select }),
    })
    // Dynamic prefixed slugs have no generated host collection type.
    return docs as Row[]
  }
  const removeAllocations = checked(async (ref: string, count: number) => {
    const collection = names.allocations
    const inconsistent = () => new ReservationError('inconsistent_allocations', 503)
    // Keep host collection hooks on the Local API. Payload 3 fans bulk deletes
    // out on one connection, so delete these rows in sequence.
    if (hasHooks(payload.collections[collection].config)) {
      const rows = await find<{ id: string | number }>(collection, { claimRef: equals(ref) })
      if (rows.length !== count) throw inconsistent()
      for (const { id } of rows) await remove(collection, id)
      return
    }
    // The default derived index needs one scoped statement on the locked session.
    const table = collectionTable(payload.db, collection)
    if (!table) throw inconsistent()
    const { and, eq } = await drizzle(payload.db)
    const tx = await session(payload, req, expected)
    const where = and(eq(table.scope, scope), eq(table.claimRef, ref))
    const columns = { id: table.id }
    // The two Drizzle builders have incompatible generic overloads. Narrow
    // the session before invoking them and share the predicates and columns.
    const removed = await ('execute' in tx
      ? tx.delete(table).where(where).returning(columns)
      : tx.delete(table).where(where).returning(columns))
    if (removed.length !== count) throw inconsistent()
  })
  async function one<Row>(collection: string, key: string): Promise<Row | undefined> {
    return (await find<Row>(collection, { identity: equals(key) }))[0]
  }
  // A preceding Local API call can run hooks that replace or clear the
  // request session. Recheck at each mutation, including each allocation.
  const create = checked((collection: string, data: object) =>
    payload.create({ ...local, collection, data: { ...data, scope } }))
  const update = checked((collection: string, id: string | number, data: object) =>
    payload.update({ ...local, collection, id, data }))
  const remove = checked((collection: string, id: string | number) =>
    payload.delete({ ...local, collection, id }))
  // The journal can outlive the method that created it. Check the original
  // request again on every call into the Local API.
  function journalRows(collection: string) {
    return {
      identity: (...parts: (string | number)[]) => identity(scope, ...parts),
      insert: (data: object) => create(collection, data),
      update: (id: string | number, data: object) => update(collection, id, data),
    }
  }
  async function catalog<K extends keyof Catalog>(kind: K, ids: string[]) {
    const docs = await find<CatalogDoc<K>>(names[kind], { ref: { in: ids } })
    if (docs.some(doc => doc.layout !== layout)) throw new ReservationError('layout_mismatch', 503)
    return new Map(docs.map(doc => [doc.ref, doc.body]))
  }
  // Keep the existing namespaces and key encoding across rolling upgrades.
  // SQLite serializes writers. PostgreSQL must also lock keys before a row exists.
  async function advisoryLock(collection: string, owner: string, key: string) {
    if (payload.db.name === 'sqlite') return
    if (payload.db.name !== 'postgres') throw new ReservationError('lock_unavailable', 503)
    const { sql } = await import('@payloadcms/db-postgres/drizzle')
    const tx = await session(payload, req, expected)
    if (!('execute' in tx)) throw new ReservationError('transaction_lost', 503)
    const encoded = JSON.stringify([collection, scope, owner, key])
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${encoded}::text, 0))`)
  }
  async function deliveryQuery(consumer: string) {
    const db = payload.db
    const table = collectionTable(db, names.deliveries)
    if (!table || !['sqlite', 'postgres'].includes(db.name)) {
      throw new ReservationError('outbox_stats_unavailable', 503)
    }
    const { sql, and, eq } = await drizzle(db)
    const tx = await session(payload, req, expected)
    const status = db.name === 'sqlite'
      ? sql`json_extract(${table.body}, '$.status')`
      : sql`(${table.body}->>'status')`
    const where = and(eq(table.scope, scope), eq(table.consumerRef, identity(consumer)))
    return { sql, tx, table, status, where, and }
  }
  // The series journal excludes a set of claims. Ordinary readers exclude one.
  async function busy(ids: string[], from: number, to: number, now: number, exclude?: string | Set<string>) {
    const excluded = (id: string) => exclude instanceof Set ? exclude.has(id) : id === exclude
    const overlaps = { low: { less_than: to }, high: { greater_than: from } }
    if (layout === 'embedded') {
      const claims = await find<Doc<Claim>>(names.claims, overlaps, { body: true })
      const requested = new Set(ids)
      const result: Busy[] = []
      for (const { body } of claims) {
        if (excluded(body.id) || !indexesCapacity(body) ||
          !(body.expiresAt === null || body.expiresAt > now)) continue
        for (const { resource, blockedStart, blockedEnd, units } of body.lines) {
          if (requested.has(resource) && blockedStart < to && blockedEnd > from) {
            result.push({ resource, blockedStart, blockedEnd, units, expiresAt: body.expiresAt })
          }
        }
      }
      return result
    }
    const rows = await find<Allocation>(names.allocations, { ...overlaps, resourceRef: { in: ids } }, {
      claimRef: true, resourceRef: true, low: true, high: true, expires: true, units: true,
    }, {
      or: [{ expires: { exists: false } }, { expires: { greater_than: now } }],
    })
    // Full-document hooks still see every overlap and can change expiry.
    return rows.values()
      .filter(r => !excluded(r.claimRef) && (r.expires == null || r.expires > now))
      .map(r => ({ resource: r.resourceRef, blockedStart: r.low, blockedEnd: r.high, units: r.units, expiresAt: r.expires }))
      .toArray()
  }
  const getClaim = (id: string) => one<Doc<Claim>>(names.claims, identity(scope, id))
  return {
    services: ids => catalog('services', ids),
    resources: ids => catalog('resources', ids),
    async waitlist(): Promise<WaitlistRows> {
      await advisoryLock(names.claims, 'waitlist', 'journal')
      const collection = names.waitlist
      return {
        ...journalRows(collection),
        one: checked((key: string) => one<WaitlistRow>(collection, key)),
        list: checked(async (where, sort, limit) => {
          const { docs } = await payload.find({ ...local, collection, limit, sort,
            where: { ...where, scope: equals(scope) } })
          return docs as WaitlistRow[]
        }),
      }
    },
    async series(actor, store) {
      return seriesJournal({
        ...journalRows(names.series), store, actor,
        find: checked(async filters => (await find<SeriesRow>(names.series, filters))[0]),
        lockSeries: checked(key => advisoryLock(names.claims, 'series', key)),
        busy: checked(busy),
        resources: checked(async ids => {
          if (!ids.length) return []
          const claims = await find<Doc<Claim>>(names.claims, { ref: { in: ids } })
          const resources = new Set<string>()
          for (const { body } of claims) {
            for (const line of body.lines) resources.add(line.resource)
          }
          return [...resources]
        }),
      })
    },
    busy,
    async ownerClaims(actor, now) {
      // Read older claims too, until the optional owner index has been backfilled.
      const rows = await find<Doc<Claim>>(names.claims, {
        high: { greater_than: now },
        or: [{ ownerRef: equals(identity(actor)) }, { ownerRef: { exists: false } }],
      })
      return rows.values().map(row => row.body).filter(body => body.actor === actor).toArray()
    },
    lockKey: (kind, key) => advisoryLock(names.claims, kind, key),
    lockCommand: (actor, key) => advisoryLock(names.commands, actor, key),
    async queueHead(consumer, claimId) {
      const { docs } = await payload.find({
        ...local, collection: names.deliveries, limit: 1, sort: 'jobRevision',
        where: { scope: equals(scope), queueRef: equals(identity(consumer, claimId)) },
      })
      return docs[0]?.body.job
    },
    async dueDeliveries(consumers, now, limit) {
      const { docs } = await payload.find({
        ...local, collection: names.deliveries, limit, sort: ['dueAt', 'identity'],
        where: { scope: equals(scope), consumerRef: { in: consumers.map(name => identity(name)) },
          dueAt: { less_than_equal: now } },
      })
      return docs.map(doc => doc.body.job)
    },
    async deadLetters(consumer, limit) {
      const { sql, tx, table, status, where, and } = await deliveryQuery(consumer)
      const stopped = payload.db.name === 'sqlite'
        ? sql`json_extract(${table.body}, '$.job.dead.stoppedAt')`
        : sql`(${table.body}->'job'->'dead'->>'stoppedAt')::bigint`
      const fields = { body: table.body }
      const filter = and(where, sql`${status} = 'dead'`)
      const rows: { body: Extract<DeliveryState, { status: 'dead' }> }[] = await ('execute' in tx
        ? tx.select(fields).from(table).where(filter).orderBy(stopped, table.id).limit(limit)
        : tx.select(fields).from(table).where(filter).orderBy(stopped, table.id).limit(limit))
      return rows.map(({ body }) => body.job.dead)
    },
    async outboxStats(consumer, now) {
      // One SQL snapshot. Separate Local API counts can straddle an acknowledgment.
      const { sql, tx, table, status, where } = await deliveryQuery(consumer)
      const failed = payload.db.name === 'sqlite'
        ? sql`json_extract(${table.body}, '$.job.firstFailedAt')`
        : sql`(${table.body}->'job'->>'firstFailedAt')::bigint`
      const fields = {
        pending: sql`count(*)`.mapWith(Number),
        dead: sql`count(*) filter (where ${status} = 'dead')`.mapWith(Number),
        firstFailedAt: sql`min(${failed})`.mapWith(Number),
        blocked: sql`count(*) filter (where ${table.dueAt} is null and ${status} <> 'dead')`.mapWith(Number),
        due: sql`count(*) filter (where ${table.dueAt} <= ${now})`.mapWith(Number),
        leased: sql`count(*) filter (where ${status} = 'leased' and ${table.dueAt} > ${now})`.mapWith(Number),
        retrying: sql`count(*) filter (where ${status} = 'retry')`.mapWith(Number),
        earliestDueAt: sql`min(${table.dueAt})`.mapWith(Number),
      }
      const query = 'execute' in tx ? tx.select(fields).from(table) : tx.select(fields).from(table)
      const [row] = await query.where(where)
      return row
    },
    async event(id) {
      return (await one<Doc<ReservationEvent>>(names.events, identity(scope, id)))?.body
    },
    async delivery(key) {
      return (await one<Doc<DeliveryState>>(names.deliveries, identity(scope, key)))?.body
    },
    async setDelivery(key, body) {
      const hash = identity(scope, key)
      const row = await one<Doc<DeliveryState>>(names.deliveries, hash)
      const job = 'job' in body ? body.job : undefined
      const data = {
        body,
        consumerRef: job ? identity(job.consumer) : null,
        queueRef: job ? identity(job.consumer, job.claimId) : null,
        jobRevision: job?.revision ?? null,
        dueAt: job?.dueAt ?? null,
      }
      if (row) await update(names.deliveries, row.id, data)
      else await create(names.deliveries, { identity: hash, ...data })
    },
    async lock(resources, services, editing = false) {
      // Always acquire resources before services, on the same connection.
      const readBody = !editing && resources.length > 0 && services.length > 0
      const staff = resources.length ? await lockCatalogRows<'resources'>(payload, req, expected,
        names.resources, scope, layout, resources, true, readBody) : undefined
      const offers = services.length ? await lockCatalogRows<'services'>(payload, req, expected,
        names.services, scope, layout, services, editing, readBody) : undefined
      if (readBody && staff && offers) return { resources: staff, services: offers }
    },
    async claim(id) { return (await getClaim(id))?.body },
    async command(actor, key) {
      return (await one<Doc<CommandRecord>>(names.commands, identity(scope, actor, key)))?.body
    },
    async save(body) {
      const indexed = indexesCapacity(body)
      const ref = body.id
      const data = {
        ref, body, identity: identity(scope, ref), ownerRef: identity(body.actor),
        low: Math.min(...body.lines.map(l => l.blockedStart)),
        high: Math.max(...body.lines.map(l => l.blockedEnd)),
      }
      if (body.revision === 1) {
        await create(names.claims, data)
      } else {
        const previous = await getClaim(ref)
        if (previous?.body.revision !== body.revision - 1) throw new ReservationError('stale_revision', 409)
        await update(names.claims, previous.id, data)
        if (layout === 'indexed') {
          await removeAllocations(ref, indexesCapacity(previous.body) ? previous.body.lines.length : 0)
        }
      }
      if (layout === 'indexed' && indexed) {
        for (const line of body.lines) {
          await create(names.allocations, {
            claimRef: ref, resourceRef: line.resource, low: line.blockedStart,
            high: line.blockedEnd, units: line.units, expires: body.expiresAt,
          })
        }
      }
    },
    async record(actor, key, body) {
      await create(names.commands, { identity: identity(scope, actor, key), body })
    },
    async enqueue(body) {
      await create(names.events, { identity: identity(scope, body.eventId), body })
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

// Capture the host before JSON parsing and authorization can replace its session.
export function routeStorage(req: PayloadRequest) {
  const { payload, transactionID } = req
  const joined = transactionID != null
  return {
    joined,
    storage: (options: Options & { scope: string }) =>
      createPayloadStorage(payload, { ...options, req: joined ? req : undefined }, transactionID),
  }
}

export function createPayloadStorage(payload: Payload, {
  scope, layout = 'embedded', serialize = false, onTransaction, req: host, collectionPrefix,
}: Options & { scope: string; req?: PayloadRequest }, originalID?: TransactionID) {
  const names = collectionNames(collectionPrefix)
  if (typeof scope !== 'string' || !scope.length || scope.length > 128 ||
      !['indexed', 'embedded'].includes(layout)) throw new TypeError('Invalid storage configuration')
  const { reader, transaction } = transactions<Writer>(payload, host, serialize, (req, expected, checked) => {
    const api = context(payload, scope, req, layout, names, expected, checked)
    if (req === undefined) return api
    // Every method on this object returns a promise. The guard preserves
    // each signature, but Object.entries erases the key-to-method mapping.
    return Object.fromEntries(Object.entries(api).map(([name, fn]) => [name, checked(fn)])) as unknown as Writer
  }, originalID, onTransaction)
  const { services, resources, busy, claim, ownerClaims } = reader
  const admin = createAdmin({ ...reader, transaction })
  return {
    joined: host !== undefined, services, resources, busy, claim, ownerClaims, transaction,
    seriesTransaction<T>(actor: string, readOnly: boolean, work: (journal: ReturnType<typeof seriesJournal>) => Promise<T>) {
      return transaction(async (tx, join) => work(await tx.series(actor, join())), readOnly)
    },
    setSchedules: (resourceId: string, schedules: Schedule[], revision: number) => admin.schedules.replace({ resourceId, schedules, revision }),
    syncCatalog: admin.catalog.apply,
    async seed(catalog: Catalog) {
      catalog = structuredClone(catalog)
      validateCatalog(catalog)
      return transaction(async tx => {
        for (const kind of ['services', 'resources'] as const) {
          for (const row of catalog[kind]) await tx.insertCatalog(kind, row)
        }
      })
    },
  }
}
