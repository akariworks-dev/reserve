import type { Busy, Catalog, Claim, Reader, ClaimState } from '@akariworks/reserve/storage'
import { ownerBound } from './schema.js'
import type { Query, Body } from './session.js'

// Series moves exclude all still-pending visits in one scoped read.
type SeriesReader = {
  busy(ids: string[], from: number, to: number, now: number, exclude: Set<string>): Promise<Busy[]>
}

export type { SeriesReader }

// Probe allocations per surviving claim. OFFSET 0 prevents a semi-join
// from scanning the entire scope when a frequent owner has few active visits.
// The engine still checks unbuffered ends and expiry at decision time.
const ownerFilter = `FROM reserve_core.claims c
  WHERE c.scope = $1
    AND c.body->>'actor' = $2
    AND c.body->>'status' NOT IN ('cancelled', 'released')
    AND ${ownerBound}(c.body) > $3
    AND EXISTS (
      SELECT 1 FROM reserve_core.allocations a
      WHERE a.scope = c.scope
        AND a.claim = c.ref
        AND a.high > $3
        AND (a.expires IS NULL OR a.expires > $3)
      OFFSET 0
    )`

export function reader(query: Query): SeriesReader & Reader {
  async function catalog<K extends keyof Catalog>(kind: K, ids: string[]) {
    const { rows } = await query<{ ref: string; body: Catalog[K][number] }>('SELECT ref, body FROM reserve_core.catalog WHERE scope=$1 AND kind=$2 AND ref=ANY($3)',
      kind, ids)
    return new Map(rows.map(row => [row.ref, row.body]))
  }
  async function ownerClaims(actor: string, now: number) {
    const result = await query<Body<Claim>>(`SELECT c.body ${ownerFilter}`, actor, now)
    return result.rows.map(row => row.body)
  }
  return {
    resources: ids => catalog('resources', ids),
    services: ids => catalog('services', ids),
    ownerClaims,
    async ownerActivity(actor, now) {
      // A decorator may overlay extra visits or further restrict the owner.
      if (this?.ownerClaims && this.ownerClaims !== ownerClaims) return this.ownerClaims(actor, now)
      const { rows } = await query<ClaimState & { id: string; ends: string[] }>(`
        SELECT c.body->>'id' AS id,
               c.body->>'status' AS status,
               c.body->'expiresAt' AS "expiresAt",
               jsonb_path_query_array(c.body, '$.lines[*].endTime') AS ends
        ${ownerFilter}`, actor, now)
      return rows.map(({ ends, ...claim }) => ({ ...claim, lines: ends.map(endTime => ({ endTime })) }))
    },
    async claim(id) {
      return (await query<Body<Claim>>('SELECT body FROM reserve_core.claims WHERE scope=$1 AND ref=$2', id)).rows[0]?.body
    },
    async busy(ids, from, to, now, exclude?: string | Set<string>) {
      const multiple = exclude instanceof Set
      const { rows } = await query<{ resource: string; low: string; high: string; units: string; expires: string | null }>(`SELECT resource, low, high, units, expires FROM reserve_core.allocations
        WHERE scope=$1 AND resource=ANY($2) AND high>$3 AND low<$4
        AND (expires IS NULL OR expires>$5) AND claim ${multiple ? '<> ALL($6::text[])' : 'IS DISTINCT FROM $6'}`,
      ids, from, to, now, multiple ? [...exclude] : exclude)
      return rows.map(row => ({
        resource: row.resource, blockedStart: Number(row.low), blockedEnd: Number(row.high),
        units: Number(row.units), expiresAt: row.expires === null ? null : Number(row.expires),
      }))
    },
  }
}
