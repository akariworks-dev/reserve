import type { PayloadRequest, Where } from 'payload'
import { indexesCapacity, ReservationError, type Busy, type Claim } from '@akariworks/reserve/storage'
import type { Options } from './index.js'
import type { Session } from './session.js'
import type { collectionNames } from './collections.js'
import type { ScopedReads } from './sql.js'

type Names = ReturnType<typeof collectionNames>

const timestamp = (ms: number) => Number.isSafeInteger(ms) && Math.abs(ms) <= 8_640_000_000_000_000

// Host rows consume capacity independently of claims. Excluding a claim on
// move or conversion must never exclude a host block with a matching ID.
export function withLocalOccupancy(internal: ReturnType<typeof occupancy>,
  read: NonNullable<Options['readLocalOccupancy']>, scope: string, req: PayloadRequest | undefined,
  session: Session): ReturnType<typeof occupancy> {
  return async (ids, from, to, now, exclude) => {
    const rows = await internal(ids, from, to, now, exclude)
    if (!ids.length) return rows
    if (req) await session.db()
    const local = await read({ scope, req, resourceIds: [...ids], from, to, now })
    if (req) await session.db()
    if (!Array.isArray(local)) throw new ReservationError('invalid_occupancy', 503)
    const requested = new Set(ids)
    for (const row of local) {
      if (!row) throw new ReservationError('invalid_occupancy', 503)
      const { resource, blockedStart, blockedEnd, units, expiresAt } = row
      if (!requested.has(resource) || !timestamp(blockedStart) || !timestamp(blockedEnd) ||
          blockedStart >= blockedEnd || !Number.isSafeInteger(units) || units <= 0 ||
          (expiresAt != null && !timestamp(expiresAt)))
        throw new ReservationError('invalid_occupancy', 503)
      if (blockedStart < to && blockedEnd > from && (expiresAt == null || expiresAt > now))
        rows.push({ resource, blockedStart, blockedEnd, units, expiresAt: expiresAt ?? null })
    }
    return rows
  }
}

type Allocation = {
  claimRef: string
  resourceRef: string
  low: number
  high: number
  units: number
  expires?: number | null
}

export function occupancy(layout: 'indexed' | 'embedded', names: Names, read: ScopedReads,
  find: <T>(collection: string, filters: Where) => Promise<T[]>) {
  const indexed = layout === 'indexed'
  const kind = indexed ? 'allocations' : 'claims'
  const slug = names[kind]
  return async function busy(ids: string[], from: number, to: number, now: number, exclude?: string | Set<string>): Promise<Busy[]> {
    // Large series must not exhaust the database's bind parameter limit.
    const largeSet = indexed && exclude instanceof Set && exclude.size > 100
    const direct = largeSet ? undefined : await read(kind)
    const excluded = (id: string) => exclude instanceof Set ? exclude.has(id) : id === exclude
    const overlaps = { low: { less_than: to }, high: { greater_than: from } }
    let claims: { body: Claim }[]
    if (direct) {
      const { table, select, ops: { and, gt, lt, or, isNull, inArray, notInArray, ne } } = direct
      const window = and(lt(table.low, to), gt(table.high, from))
      if (indexed) {
        let keep
        if (typeof exclude === 'string') keep = ne(table.claimRef, exclude)
        else if (exclude?.size) keep = notInArray(table.claimRef, [...exclude])
        return select({
          resource: table.resourceRef, blockedStart: table.low, blockedEnd: table.high,
          units: table.units, expiresAt: table.expires,
        }, window, inArray(table.resourceRef, ids),
          or(isNull(table.expires), gt(table.expires, now)), keep)
      }
      claims = await select({ body: table.body }, window)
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
