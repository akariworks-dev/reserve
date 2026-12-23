// @ts-check
import { fields, instant } from '@akariworks/reserve-contracts'

// Convert a depth-0 export from one tenant. Require an audited occupancy
// snapshot for each item. Current service defaults may have changed.
/**
 * @typedef {import('@akariworks/reserve/admin').HistoricalClaim} Claim
 * @typedef {string | number} Reference
 * @typedef {{ resource: Reference, service: Reference, guestCount: number, startTime: string, endTime: string }} Item
 * @typedef {{ id: Reference, status: Claim['status'] } & ({ items: Item[] } | (Item & { items?: null | [] }))} Row
 * @param {readonly Row[]} rows
 * @param {ReadonlyMap<string, { actor: Reference, lines: (Item & { units: number, blockedStart: number, blockedEnd: number })[] }>} snapshots
 * @returns {Claim[]}
 */
export function payload3Claims(rows, snapshots) {
  if (!Array.isArray(rows)) throw TypeError('Expected an array of reservations')
  const ids = new Set()
  /** @param {unknown} value */
  const ref = value => {
    if (!(Number.isSafeInteger(value) || typeof value === 'string' && value.trim())) {
      throw TypeError('Expected a depth-0 ID')
    }
    return String(value)
  }
  return Array.from(rows, row => {
    const id = ref(row.id)
    if (ids.has(id)) throw Error('Duplicate reservation ' + id)
    ids.add(id)
    const snapshot = snapshots.get(id)
    if (row.items != null && !Array.isArray(row.items)) throw Error('Reconcile reservation ' + id)
    const items = row.items?.length ? row.items : ['resource' in row ? row : undefined]
    if (!snapshot || snapshot.lines.length !== items.length ||
        !['pending','confirmed','cancelled'].includes(row.status)) {
      throw Error('Reconcile reservation ' + id)
    }
    const lines = Array.from(items, (item, index) => {
      if (!item) throw Error('Reconcile allocation ' + id + '/' + index)
      const { resource, service, guestCount, startTime, endTime } = item
      const saved = snapshot.lines[index]
      if (ref(resource) !== ref(saved.resource) || ref(service) !== ref(saved.service) ||
          instant(startTime) !== instant(saved.startTime) ||
          instant(endTime) !== instant(saved.endTime) ||
          guestCount !== saved.guestCount || !Number.isSafeInteger(guestCount) || guestCount < 1 ||
          !Number.isSafeInteger(saved.units) || saved.units < 1 ||
          !Number.isSafeInteger(saved.blockedStart) || !Number.isSafeInteger(saved.blockedEnd) ||
          saved.blockedStart > Date.parse(startTime) || saved.blockedEnd < Date.parse(endTime) ||
          Date.parse(startTime) >= Date.parse(endTime)) throw Error('Reconcile allocation ' + id + '/' + index)
      return { resource: ref(resource), service: ref(service), guestCount, startTime, endTime,
        units: saved.units, blockedStart: saved.blockedStart, blockedEnd: saved.blockedEnd }
    })
    return { id, actor: ref(snapshot.actor), status: row.status, lines }
  })
}

// One tenant, one audited export. Convert before slicing so even a duplicate
// in the last batch stops the run before the first transaction.
/**
 * @param {Pick<import('@akariworks/reserve').Host, 'importClaims'>} reserve
 * @param {{
 *   scope: string, grants: { importClaims: true }, dryRun?: boolean,
 *   rows: Parameters<typeof payload3Claims>[0],
 *   snapshots: Parameters<typeof payload3Claims>[1]
 * }} input
 */
export async function importPayload3Export(reserve, input) {
  fields(input, ['scope', 'grants', 'dryRun', 'rows', 'snapshots'])
  const { scope, grants, dryRun = true, rows, snapshots } = input
  const claims = payload3Claims(rows, snapshots)
  const totals = { dryRun, batches: 0, planned: 0, inserted: 0, unchanged: 0 }
  // Delegate authorization and input checks to the host even for an empty export.
  if (!claims.length) await reserve.importClaims({ scope, grants, dryRun, claims })
  for (let offset = 0; offset < claims.length; offset += 500) {
    const result = await reserve.importClaims({
      scope, grants, dryRun, claims: claims.slice(offset, offset + 500),
    })
    totals.batches++
    totals.planned += result.planned
    totals.inserted += result.inserted
    totals.unchanged += result.unchanged
  }
  return totals
}
