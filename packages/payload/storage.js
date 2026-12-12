import { createHash, randomUUID } from 'node:crypto'
import { commitTransaction, createPayloadRequest, initTransaction, killTransaction } from 'payload'
import { ReservationError } from '@reserve/engine'

const serial = new WeakMap()
const identity = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex')
const equals = value => ({ equals: value })
const active = claim => !['cancelled', 'released'].includes(claim.status)

function context(payload, scope, req, layout) {
  const local = { overrideAccess: true, depth: 0, req }
  async function find(collection, filters) {
    const { docs } = await payload.find({
      ...local, collection, pagination: false, limit: 0, where: { scope: equals(scope), ...filters },
    })
    return docs
  }
  async function one(collection, key) {
    return (await find(collection, { identity: equals(key) }))[0]
  }
  function create(collection, data) {
    return payload.create({ ...local, collection, data: { ...data, scope } })
  }
  async function catalog(kind, ids) {
    const docs = await find('reserve-' + kind, { ref: { in: ids } })
    if (docs.some(doc => doc.layout !== layout)) throw new ReservationError('layout_mismatch', 503)
    return new Map(docs.map(doc => [doc.ref, doc.body]))
  }
  const getClaim = id => one('reserve-claims', identity(scope, id))
  return {
    services: ids => catalog('services', ids),
    resources: ids => catalog('resources', ids),
    async busy(ids, from, to, now, exclude) {
      const overlaps = { low: { less_than: to }, high: { greater_than: from } }
      if (layout === 'embedded') {
        const claims = await find('reserve-claims', overlaps)
        return claims.flatMap(({ body }) =>
          body.id !== exclude && active(body) && (body.expiresAt === null || body.expiresAt > now)
            ? body.lines.filter(l => ids.includes(l.resource) && l.blockedStart < to && l.blockedEnd > from)
            : [])
      }
      const rows = await find('reserve-allocations', { ...overlaps, resourceRef: { in: ids } })
      return rows.filter(r => r.claimRef !== exclude && (r.expires == null || r.expires > now))
        .map(r => ({ resource: r.resourceRef, blockedStart: r.low, blockedEnd: r.high, units: r.units }))
    },
    async lock(resources, services) {
      // Lock in domain ID order, sequentially on a single transaction.
      for (const [collection, ids] of [['reserve-resources', resources], ['reserve-services', services]]) {
        if (!ids.length) continue
        const docs = await find(collection, { ref: { in: ids } })
        if (docs.some(doc => doc.layout !== layout)) throw new ReservationError('layout_mismatch', 503)
        const keys = new Map(docs.map(doc => [doc.ref, doc.id]))
        for (const key of ids) {
          if (!keys.has(key)) throw new ReservationError('unknown_resource_or_service', 404)
          await payload.db.updateOne({
            collection, req, id: keys.get(key), data: { bookingLock: randomUUID() }, returning: false,
          })
        }
      }
    },
    async claim(id) { return (await getClaim(id))?.body },
    async command(actor, key) {
      return (await one('reserve-commands', identity(scope, actor, key)))?.body
    },
    async save(body) {
      const ref = body.id
      const data = {
        ref, body, identity: identity(scope, ref),
        low: Math.min(...body.lines.map(l => l.blockedStart)),
        high: Math.max(...body.lines.map(l => l.blockedEnd)),
      }
      if (body.revision === 1) {
        await create('reserve-claims', data)
      } else {
        const previous = await getClaim(ref)
        if (previous?.body.revision !== body.revision - 1) throw new ReservationError('stale_revision', 409)
        await payload.update({ ...local, collection: 'reserve-claims', id: previous.id, data })
        if (layout === 'indexed') {
          const removed = await payload.delete({
            ...local, collection: 'reserve-allocations', where: { scope: equals(scope), claimRef: equals(ref) },
          })
          if (removed.errors?.length || removed.docs.length !== previous.body.lines.length) {
            throw new ReservationError('inconsistent_allocations', 503)
          }
        }
      }
      if (layout === 'indexed' && active(body)) {
        for (const line of body.lines) {
          await create('reserve-allocations', {
            claimRef: ref, resourceRef: line.resource, low: line.blockedStart,
            high: line.blockedEnd, units: line.units, expires: body.expiresAt,
          })
        }
      }
    },
    async record(actor, key, body) {
      await create('reserve-commands', { identity: identity(scope, actor, key), body })
    },
    async enqueue(body) {
      await create('reserve-events', { identity: identity(scope, body.eventId), body })
    },
    async replaceSchedules(resourceId, schedules, revision) {
      const row = await one('reserve-resources', identity(scope, resourceId))
      if (!row || (row.body.scheduleRevision ?? 0) !== revision) {
        throw new ReservationError('stale_schedule', 409)
      }
      const body = { ...row.body, schedules, scheduleRevision: revision + 1 }
      await payload.update({ ...local, collection: 'reserve-resources', id: row.id, data: { body } })
      return body.scheduleRevision
    },
    async insertCatalog(kind, body) {
      await create('reserve-' + kind, { identity: identity(scope, body.id), ref: body.id, layout, body })
    },
  }
}

export function createPayloadStorage(payload, { scope, layout = 'embedded', serialize = false }) {
  if (typeof scope !== 'string' || !scope.length || scope.length > 128 ||
      !['indexed', 'embedded'].includes(layout)) throw new TypeError('Invalid storage configuration')
  const { services, resources, busy } = context(payload, scope, undefined, layout)
  async function attempt(work) {
    const req = await createPayloadRequest({ payload })
    if (!await initTransaction(req)) throw new ReservationError('transaction_required', 503)
    try {
      const result = await work(context(payload, scope, req, layout))
      if (req.transactionID == null) throw new ReservationError('transaction_lost', 503)
      await commitTransaction(req)
      return result
    } catch (error) {
      await killTransaction(req)
      throw error
    }
  }
  function transaction(work) {
    if (!serialize) return attempt(work)
    // Share SQLite's single-writer queue across all requests to this adapter.
    const job = (serial.get(payload.db) ?? Promise.resolve()).then(() => attempt(work))
    serial.set(payload.db, job.then(() => {}, () => {}))
    return job
  }
  return {
    services, resources, busy, transaction,
    // A trusted host operation. Schedule changes share the writer lock with
    // checkout. Existing bookings keep their allocation windows.
    async setSchedules(resourceId, schedules, revision) {
      if (!Array.isArray(schedules) || !Number.isSafeInteger(revision) || revision < 0) {
        throw new ReservationError('invalid_schedule')
      }
      return transaction(async tx => {
        await tx.lock([resourceId], [])
        return tx.replaceSchedules(resourceId, schedules, revision)
      })
    },
    async seed(catalog) {
      return transaction(async tx => {
        for (const kind of ['services', 'resources']) {
          for (const row of catalog[kind]) await tx.insertCatalog(kind, row)
        }
      })
    },
  }
}
