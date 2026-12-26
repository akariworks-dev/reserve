import { ReservationError, type Catalog, type CreationLine, type CreationLock, type LockedCatalog, type Transaction } from '@akariworks/reserve/storage'
import type { Query } from './session.js'

type CatalogRow = {
  [K in keyof Catalog]: { kind: K; ref: string; body: Catalog[K][number] }
}[keyof Catalog]

const maxCreationLocks = 64

// Fixed UTC buckets, independent of the appointment's display timezone.
// A missing plan or an excessive number of locks selects the full row path.
function bucketKeys(lines: readonly CreationLine[], width: number, limit: number) {
  if (!lines?.length) return
  const keys = new Set<string>()
  for (const { resource, blockedStart: low, blockedEnd: high } of lines) {
    if (!Number.isSafeInteger(low) || !Number.isSafeInteger(high) || low >= high) return
    const last = Math.floor((high - 1) / width)
    for (let bucket = Math.floor(low / width); bucket <= last; bucket++) {
      keys.add(JSON.stringify([resource, bucket]))
      if (keys.size > limit) return
    }
  }
  return [...keys].sort()
}

export function dayKeys(lines: readonly CreationLine[]) {
  return bucketKeys(lines, 86_400_000, maxCreationLocks)
}

// Five-minute UTC buckets cover the entire half-open buffered interval.
// Count shared day keys against the same budget as exclusive time keys.
export function timeKeys(lines: readonly CreationLine[], days: string[]) {
  return bucketKeys(lines, 300_000, maxCreationLocks - days.length)
}

// Depend on all service locks before taking day locks. The count in the final
// SELECT forces every key to be acquired before returning the locked catalog.
// Exclusive day locks fence time-mode writers via the same shared key.
// Take every shared day lock before any exclusive time lock. If the time
// budget is exceeded, select the exclusive day path before taking any lock.
const timeGate = `, locked_times AS MATERIALIZED (
  SELECT pg_advisory_xact_lock(hashtextextended(
    json_build_array('reserve_core.resource_times', $1::text, k)::text, 0))
  FROM unnest($5::text[]) WITH ORDINALITY AS t(k,n)
  WHERE (SELECT count(*) FROM locked_days) = cardinality($4)
  ORDER BY n
) SELECT * FROM locked_resources WHERE (SELECT count(*) FROM locked_times) = cardinality($5)`

function dayGate(shared: boolean) {
  return `, locked_days AS MATERIALIZED (
  SELECT ${shared ? 'pg_advisory_xact_lock_shared' : 'pg_advisory_xact_lock'}(hashtextextended(
    json_build_array('reserve_core.resource_days', $1::text, k)::text, 0))
  FROM unnest($4::text[]) WITH ORDINALITY AS d(k,n)
  WHERE (SELECT count(*) FROM locked_services) = cardinality($3)
  ORDER BY n
)` + (shared ? timeGate :
    ' SELECT * FROM locked_resources WHERE (SELECT count(*) FROM locked_days) = cardinality($4)')
}

export function catalogLocks(query: Query, singleCreate: boolean, byTime = false) {
  let acquired = false
  async function lock(resources: string[], services: string[], editing = false, days?: string[], times?: string[]) {
    if (!resources.length && !services.length) return
    // Never upgrade a shared resource lock inside a single-command checkout.
    if (singleCreate && acquired) throw new ReservationError('transaction_lost', 503)
    acquired = true
    if (!editing && resources.length && services.length) {
      // The count dependency forces every resource lock before the first
      // service lock, regardless of the order in which UNION ALL is read.
      // Occupancy needs its own READ COMMITTED snapshot after any wait.
      const { rows } = await query<CatalogRow>(`WITH locked_resources AS (
          SELECT kind, ref, body FROM reserve_core.catalog
          WHERE scope=$1 AND kind='resources' AND ref=ANY($2::text[])
          ORDER BY ref FOR ${days ? 'SHARE' : 'UPDATE'}
        ), locked_services AS (
          SELECT kind, ref, body FROM reserve_core.catalog
          WHERE scope=$1 AND kind='services' AND ref=ANY($3::text[])
            AND (SELECT count(*) FROM locked_resources)=cardinality($2)
          ORDER BY ref FOR SHARE
        )
        ${days ? dayGate(!!times) : 'SELECT * FROM locked_resources'} UNION ALL SELECT * FROM locked_services`,
        resources, services, ...(days ? [days] : []), ...(times ? [times] : []))
      if (rows.length !== resources.length + services.length)
        throw new ReservationError('unknown_resource_or_service', 404)
      const catalog: LockedCatalog = { resources: new Map(), services: new Map() }
      for (const { kind, ref, body } of rows) {
        if (kind === 'resources') catalog.resources.set(ref, body)
        else catalog.services.set(ref, body)
      }
      return catalog
    }
    for (const [kind, ids] of [['resources', resources], ['services', services]] as const) {
      if (!ids.length) continue
      const mode = editing || kind === 'resources' ? 'UPDATE' : 'SHARE'
      const result = await query(`SELECT ref FROM reserve_core.catalog
        WHERE scope=$1 AND kind=$2 AND ref=ANY($3) ORDER BY ref FOR ${mode}`, kind, ids)
      if (result.rowCount !== ids.length) throw new ReservationError('unknown_resource_or_service', 404)
    }
  }
  const lockCreation: CreationLock = lines => {
    const days = dayKeys(lines)
    const times = byTime && days ? timeKeys(lines, days) : undefined
    return lock([...new Set(lines.map(l => l.resource))], [...new Set(lines.map(l => l.service))], false, days, times)
  }
  const lockCatalog: Transaction['lock'] = (resources, services, editing) => lock(resources, services, editing)
  return { lockCatalog, lockCreation }
}
