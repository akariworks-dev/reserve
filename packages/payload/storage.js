import { seriesJournal } from './journal.js'
import { guard, joinedStorage, session, transactions } from './request.js'
import { createHash, randomUUID } from 'node:crypto'
import { ReservationError, validateCatalog } from '@akariworks/reserve'

import { collectionNames } from './collections.js'
import { createAdmin } from '@akariworks/reserve/admin'

const identity = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex')
const equals = value => ({ equals: value })
const active = claim => !['cancelled', 'released'].includes(claim.status)

function collectionTable(db, slug) {
  const key = slug.replaceAll('-', '_')
  return db.tables[db.tableNameMap.get(key) ?? key]
}

function drizzle(db) {
  if (db.name === 'sqlite') return import('@payloadcms/db-sqlite/drizzle')
  if (db.name === 'postgres') return import('@payloadcms/db-postgres/drizzle')
  throw new ReservationError('catalog_lock_unavailable', 503)
}

// Read the actual locked version on the request connection. A preceding
// Local API lookup could go stale while waiting for a concurrent editor.
async function lockCatalogRows(payload, req, expected, slug, scope, layout, ids, exclusive, readBody) {
  const db = payload.db
  const table = collectionTable(db, slug)
  if (!table) throw new ReservationError('catalog_lock_unavailable', 503)
  const { and, eq, inArray } = await drizzle(db)
  const tx = await session(payload, req, expected)
  const where = and(eq(table.scope, scope), inArray(table.ref, ids))
  const columns = { ref: table.ref, layout: table.layout, ...(readBody && { body: table.body }) }
  // PostgreSQL writers use the same primary-key order as catalog edits.
  // SQLite takes a write lock and returns the rows in a single batch.
  const rows = db.name === 'postgres'
    ? await tx.select(columns).from(table).where(where).orderBy(table.id).for(exclusive ? 'update' : 'share')
    : await tx.update(table).set({ bookingLock: randomUUID() }).where(where).returning(columns)
  if (rows.some(row => row.layout !== layout)) throw new ReservationError('layout_mismatch', 503)
  const locked = new Map(rows.map(row => [row.ref, row.body]))
  if (ids.some(id => !locked.has(id))) throw new ReservationError('unknown_resource_or_service', 404)
  if (rows.length !== ids.length) throw new ReservationError('catalog_changed', 409)
  return locked
}

const hasHooks = config => Object.values(config.hooks ?? {}).some(list => list?.length)

// Local API hooks can inspect sibling fields. Keep their original document
// and query shape, including when a host adds nested or rich text fields.
function occupancySelect(config, fields) {
  if (config.select || hasHooks(config) || config.fields.some(field =>
    field.hooks?.afterRead?.length || field.fields || field.tabs || field.blocks || field.type === 'richText'
  )) return
  return fields
}

function context(payload, scope, req, layout, names, expected) {
  const local = { overrideAccess: true, depth: 0, req }
  async function find(collection, filters, fields, projectedFilters) {
    const select = fields && occupancySelect(payload.collections[collection].config, fields)
    const { docs } = await payload.find({
      ...local, collection, pagination: false, limit: 0,
      where: { scope: equals(scope), ...filters, ...(select && projectedFilters) },
      ...(select && { select }),
    })
    return docs
  }
  async function removeAllocations(ref, count) {
    const collection = names.allocations
    const inconsistent = () => new ReservationError('inconsistent_allocations', 503)
    // Keep host collection hooks on the Local API. Payload 3 fans bulk deletes
    // out on one connection, so delete these rows in sequence.
    if (hasHooks(payload.collections[collection].config)) {
      const rows = await find(collection, { claimRef: equals(ref) })
      if (rows.length !== count) throw inconsistent()
      for (const { id } of rows) await payload.delete({ ...local, collection, id })
      return
    }
    // The default derived index needs one scoped statement on the locked session.
    const table = collectionTable(payload.db, collection)
    if (!table) throw inconsistent()
    const { and, eq } = await drizzle(payload.db)
    const tx = await session(payload, req, expected)
    const removed = await tx.delete(table)
      .where(and(eq(table.scope, scope), eq(table.claimRef, ref)))
      .returning({ id: table.id })
    if (removed.length !== count) throw inconsistent()
  }
  async function one(collection, key) {
    return (await find(collection, { identity: equals(key) }))[0]
  }
  function create(collection, data) {
    return payload.create({ ...local, collection, data: { ...data, scope } })
  }
  // The journal can outlive the method that created it. Check the original
  // request again on every call into the Local API.
  function journalRows(collection) {
    const checked = guard(payload, req, expected)
    return {
      identity: (...parts) => identity(scope, ...parts),
      insert: checked(data => create(collection, data)),
      update: checked((id, data) => payload.update({ ...local, collection, id, data })),
    }
  }
  async function catalog(kind, ids) {
    const docs = await find(names[kind], { ref: { in: ids } })
    if (docs.some(doc => doc.layout !== layout)) throw new ReservationError('layout_mismatch', 503)
    return new Map(docs.map(doc => [doc.ref, doc.body]))
  }
  // Keep the existing namespaces and key encoding across rolling upgrades.
  // SQLite serializes writers. PostgreSQL must also lock keys before a row exists.
  async function advisoryLock(collection, owner, key) {
    if (payload.db.name === 'sqlite') return
    if (payload.db.name !== 'postgres') throw new ReservationError('lock_unavailable', 503)
    const { sql } = await import('@payloadcms/db-postgres/drizzle')
    const tx = await session(payload, req, expected)
    const encoded = JSON.stringify([collection, scope, owner, key])
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${encoded}::text, 0))`)
  }
  async function deliveryQuery(consumer) {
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
      const where=and(eq(table.scope,scope),eq(table.consumerRef,identity(consumer)))
      return {sql,tx,table,status,where,and}
  }
  // The series journal excludes a set of claims. Ordinary readers exclude one.
  async function busy(ids, from, to, now, exclude) {
    const excluded = id => exclude instanceof Set ? exclude.has(id) : id === exclude
    const overlaps = { low: { less_than: to }, high: { greater_than: from } }
    if (layout === 'embedded') {
      const claims = await find(names.claims, overlaps, { body: true })
      return claims.flatMap(({ body }) =>
        !excluded(body.id) && active(body) && (body.expiresAt === null || body.expiresAt > now)
          ? body.lines.filter(l => ids.includes(l.resource) && l.blockedStart < to && l.blockedEnd > from)
            .map(line => ({ ...line, expiresAt: body.expiresAt }))
          : [])
    }
    const rows = await find(names.allocations, { ...overlaps, resourceRef: { in: ids } }, {
      claimRef: true, resourceRef: true, low: true, high: true, expires: true, units: true,
    }, {
      or: [{ expires: { exists: false } }, { expires: { greater_than: now } }],
    })
    // Full-document hooks still see every overlap and can change expiry.
    return rows.filter(r => !excluded(r.claimRef) && (r.expires == null || r.expires > now))
      .map(r => ({ resource: r.resourceRef, blockedStart: r.low, blockedEnd: r.high, units: r.units, expiresAt: r.expires }))
  }
  const getClaim = id => one(names.claims, identity(scope, id))
  return {
    services: ids => catalog('services', ids),
    resources: ids => catalog('resources', ids),
    async waitlist() {
      await advisoryLock(names.claims, 'waitlist', 'journal')
      const collection = names.waitlist
      const checked = guard(payload, req, expected)
      return {
        ...journalRows(collection),
        one: checked(key => one(collection, key)),
        list: checked(async (where, sort, limit) => {
          const { docs } = await payload.find({ ...local, collection, limit, sort,
            where: { ...where, scope: equals(scope) } })
          return docs
        }),
      }
    },
    series(actor, store) {
      const checked = guard(payload, req, expected)
      return seriesJournal({
        ...journalRows(names.series), store, actor,
        find: checked(async filters => (await find(names.series, filters))[0]),
        lockSeries: checked(key => advisoryLock(names.claims, 'series', key)),
        busy: checked(busy),
        resources: checked(async ids => {
          if (!ids.length) return []
          const claims = await find(names.claims, { ref: { in: ids } })
          return [...new Set(claims.flatMap(({ body }) => body.lines.map(line => line.resource)))]
        }),
      })
    },
    busy,
    async ownerClaims(actor, now) {
      // Read older claims too, until the optional owner index has been backfilled.
      const rows = await find(names.claims, {
        high: { greater_than: now },
        or: [{ ownerRef: equals(identity(actor)) }, { ownerRef: { exists: false } }],
      })
      return rows.map(row => row.body).filter(body => body.actor === actor)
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
    async deadLetters(consumer,limit) {
      const {sql,tx,table,status,where,and}=await deliveryQuery(consumer)
      const stopped = payload.db.name === 'sqlite'
        ? sql`json_extract(${table.body}, '$.job.dead.stoppedAt')`
        : sql`(${table.body}->'job'->'dead'->>'stoppedAt')::bigint`
      const rows=await tx.select({body:table.body}).from(table)
        .where(and(where,sql`${status} = 'dead'`)).orderBy(stopped,table.id).limit(limit)
      return rows.map(row=>row.body.job.dead)
    },
    async outboxStats(consumer, now) {
      // One SQL snapshot. Separate Local API counts can straddle an acknowledgment.
      const {sql,tx,table,status,where}=await deliveryQuery(consumer)
      const failed = payload.db.name === 'sqlite'
        ? sql`json_extract(${table.body}, '$.job.firstFailedAt')`
        : sql`(${table.body}->'job'->>'firstFailedAt')::bigint`
      const [row] = await tx.select({
        pending: sql`count(*)`.mapWith(Number),
        dead: sql`count(*) filter (where ${status} = 'dead')`.mapWith(Number),
        firstFailedAt: sql`min(${failed})`.mapWith(Number),
        blocked: sql`count(*) filter (where ${table.dueAt} is null and ${status} <> 'dead')`.mapWith(Number),
        due: sql`count(*) filter (where ${table.dueAt} <= ${now})`.mapWith(Number),
        leased: sql`count(*) filter (where ${status} = 'leased' and ${table.dueAt} > ${now})`.mapWith(Number),
        retrying: sql`count(*) filter (where ${status} = 'retry')`.mapWith(Number),
        earliestDueAt: sql`min(${table.dueAt})`.mapWith(Number),
      }).from(table).where(where)
      return row
    },
    async event(id) {
      return (await one(names.events, identity(scope, id)))?.body
    },
    async delivery(key) {
      return (await one(names.deliveries, identity(scope, key)))?.body
    },
    async setDelivery(key, body) {
      const hash = identity(scope, key)
      const row = await one(names.deliveries, hash)
      const { job } = body
      const data = {
        body,
        consumerRef: job ? identity(job.consumer) : null,
        queueRef: job ? identity(job.consumer, job.claimId) : null,
        jobRevision: job?.revision ?? null,
        dueAt: job?.dueAt ?? null,
      }
      if (row) await payload.update({ ...local, collection: names.deliveries, id: row.id, data })
      else await create(names.deliveries, { identity: hash, ...data })
    },
    async lock(resources, services, editing = false) {
      // Always acquire resources before services, on the same connection.
      const catalog = !editing && resources.length && services.length ? {} : undefined
      for (const [kind, ids] of [['resources', resources], ['services', services]]) {
        if (!ids.length) continue
        const rows = await lockCatalogRows(payload, req, expected, names[kind], scope, layout, ids,
          editing || kind === 'resources', Boolean(catalog))
        if (catalog) catalog[kind] = rows
      }
      return catalog
    },
    async claim(id) { return (await getClaim(id))?.body },
    async command(actor, key) {
      return (await one(names.commands, identity(scope, actor, key)))?.body
    },
    async save(body) {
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
        await payload.update({ ...local, collection: names.claims, id: previous.id, data })
        if (layout === 'indexed') {
          await removeAllocations(ref, previous.body.lines.length)
        }
      }
      if (layout === 'indexed' && active(body)) {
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
      const row = await one(names.resources, identity(scope, resourceId))
      if (!row || (row.body.scheduleRevision ?? 0) !== revision) {
        throw new ReservationError('stale_schedule', 409)
      }
      const body = { ...row.body, schedules, scheduleRevision: revision + 1 }
      await payload.update({ ...local, collection: names.resources, id: row.id, data: { body } })
      return body.scheduleRevision
    },
    async updateCatalog(kind, body) {
      const row = await one(names[kind], identity(scope, body.id))
      if (!row || row.layout !== layout) throw new ReservationError('catalog_changed', 409)
      await payload.update({ ...local, collection: names[kind], id: row.id, data: { body } })
    },
    async insertCatalog(kind, body) {
      await create(names[kind], { identity: identity(scope, body.id), ref: body.id, layout, body })
    },
  }
}

export function createPayloadStorage(payload, {
  scope, layout = 'embedded', serialize = false, req: host, collectionPrefix,
}) {
  const names = collectionNames(collectionPrefix)
  if (typeof scope !== 'string' || !scope.length || scope.length > 128 ||
      !['indexed', 'embedded'].includes(layout)) throw new TypeError('Invalid storage configuration')
  const { reader, transaction } = transactions(payload, host, serialize, (req, expected) => {
    const api = context(payload, scope, req, layout, names, expected)
    if (req === undefined) return api
    const checked = guard(payload, req, expected)
    return Object.fromEntries(Object.entries(api).map(([name, fn]) => [name, checked(fn)]))
  })
  const { services, resources, busy, claim, ownerClaims } = reader
  const admin = createAdmin({ transaction })
  return {
    joined: host !== undefined, services, resources, busy, claim, ownerClaims, transaction,
    seriesTransaction(actor, readOnly, work) {
      return transaction(async tx => work(await tx.series(actor, joinedStorage(tx))), readOnly)
    },
    setSchedules: (resourceId, schedules, revision) => admin.schedules.replace({ resourceId, schedules, revision }),
    syncCatalog: admin.catalog.apply,
    async seed(catalog) {
      catalog = structuredClone(catalog)
      validateCatalog(catalog)
      return transaction(async tx => {
        for (const kind of ['services', 'resources']) {
          for (const row of catalog[kind]) await tx.insertCatalog(kind, row)
        }
      })
    },
  }
}
