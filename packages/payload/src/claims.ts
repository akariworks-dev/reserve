import type { SeriesCreated } from '@akariworks/reserve-contracts/series'
import { ReservationError } from '@akariworks/reserve'
import { indexesCapacity, type Claim, type OwnerActivity, type Transaction } from '@akariworks/reserve/storage'
import { identity, equals, type Doc, type LocalRows } from './local.js'
import { collectionTable, drizzle, hasHooks, standard } from './sql.js'

type Claims = Required<Pick<Transaction, 'ownerClaims' | 'ownerActivity' | 'claim' | 'save'>>

// Only a read-only series view can share claim rows. Edits must still reload
// each visit after waiting for locks. Keep each lookup inside the live session.
export function seriesClaims({ payload, names, scope, read, checked }: LocalRows, fallback: Transaction['claim']) {
  let cached: { series: SeriesCreated; claims: Map<string, Claim | undefined> } | undefined
  return checked(async (id: string, series?: SeriesCreated) => {
    if (!series || series.occurrences.length < 2 || series.occurrences.length > 100) return fallback(id)
    if (cached?.series !== series) {
      const direct = await read('claims')
      if (!direct) return fallback(id)
      const { table, select, ops: { inArray } } = direct
      const keys = series.occurrences.map(({ receipt }) => identity(scope, receipt.id))
      const rows = await select({ identity: table.identity, body: table.body }, inArray(table.identity, keys))
      const claims = new Map<string, Claim | undefined>(keys.map(key => [key, undefined]))
      for (const row of rows) claims.set(row.identity, row.body)
      cached = { series, claims }
    } else if (!standard(payload.collections[names.claims].config, 'claims')) {
      cached = undefined
      return fallback(id)
    }
    const key = identity(scope, id)
    return cached.claims.has(key) ? cached.claims.get(key) : fallback(id)
  })
}

export function claimStorage(rows: LocalRows): Claims {
  const { payload, session, scope, layout, names, checked, read, find, one, remove, update, create } = rows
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
    const tx = await session.db()
    const where = and(eq(table.scope, scope), eq(table.claimRef, ref))
    const columns = { id: table.id }
    // The two Drizzle builders have incompatible generic overloads. Narrow
    // the session before invoking them and share the predicates and columns.
    const removed = await ('execute' in tx
      ? tx.delete(table).where(where).returning(columns)
      : tx.delete(table).where(where).returning(columns))
    if (removed.length !== count) throw inconsistent()
  })

  async function ownedClaims(actor: string, now: number, activity: false): Promise<Claim[]>
  async function ownedClaims(actor: string, now: number, activity: true): Promise<OwnerActivity[]>
  async function ownedClaims(actor: string, now: number, activity: boolean): Promise<OwnerActivity[]> {
    const owner = identity(actor)
    const direct = await read('claims')
    let rows: { body: Claim }[]
    if (direct) {
      const { table, select, ops: { and, eq, gt, isNull, or, sql } } = direct
      // Legacy rows lack the lookup key. Avoid loading other owners' histories.
      const storedActor = payload.db.name === 'sqlite'
        ? sql`json_extract(${table.body}, '$.actor')`
        : sql`(${table.body}->>'actor')`
      if (activity && payload.db.name === 'postgres') {
        const visits = await select({
          id: sql`${table.body}->>'id'`,
          status: sql`${table.body}->>'status'`,
          expiresAt: sql`${table.body}->'expiresAt'`,
          ends: sql`jsonb_path_query_array(${table.body}, '$.lines[*].endTime')`,
        }, gt(table.high, now), or(eq(table.ownerRef, owner), isNull(table.ownerRef)), eq(storedActor, actor))
        return visits.map(({ ends, ...claim }) => ({
          ...claim, lines: ends.map((endTime: string) => ({ endTime })),
        }))
      }
      rows = await select({ body: table.body }, gt(table.high, now),
        or(eq(table.ownerRef, owner), and(isNull(table.ownerRef), eq(storedActor, actor))))
    } else {
      // A read hook can transform the owner after the stored lookup key
      // was generated. Only use that key when the actor is unchanged.
      const config = payload.collections[names.claims].config
      const transforms = config.hooks?.beforeRead?.length || config.hooks?.afterRead?.length ||
        config.fields.some(field => 'name' in field && field.name === 'body' && 'hooks' in field && field.hooks?.afterRead?.length)
      rows = await find(names.claims, {
        high: { greater_than: now },
        ...(!transforms && { or: [{ ownerRef: equals(owner) }, { ownerRef: { exists: false } }] }),
      })
    }
    return rows.values().map(row => row.body).filter(body => body.actor === actor).toArray()
  }

  const getClaim = (id: string) => one<Doc<Claim>>(names.claims, identity(scope, id))
  return {
    ownerClaims: (actor, now) => ownedClaims(actor, now, false),
    ownerActivity: (actor, now) => ownedClaims(actor, now, true),
    async claim(id) {
      const direct = await read('claims')
      if (!direct) return (await getClaim(id))?.body
      const { table, select, ops: { eq } } = direct
      const [row] = await select({ body: table.body }, eq(table.identity, identity(scope, id)))
      return row?.body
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
  }
}
