import type { Busy, Claim, LockedCatalog, Reader, Storage } from '@akariworks/reserve/storage'
import type { NormalizedPlan } from '@akariworks/reserve-contracts'
import { subset } from './catalog.js'
import { requireThat } from '@akariworks/reserve-contracts'
import { assignmentFor, ranked, snapshot, shiftPlan, prepare, assess } from '@akariworks/reserve/series-support'

export type Options = Parameters<typeof prepare>[2]

// Resolve the assignment from the prepared definition, including after a lock wait.
async function resolveVisit(reader: Reader, options: Options, plan: NormalizedPlan,
  autoAssign?: string, services?: LockedCatalog['services']) {
  const prepared = await prepare(reader, plan, options, undefined, services)
  return { prepared, assignment: assignmentFor(prepared, autoAssign) }
}

export async function assessVisit(reader: Reader, options: Options, template: NormalizedPlan,
  startTime: string, autoAssign?: string) {
  const plan = shiftPlan(template, startTime)
  const { prepared, assignment } = await resolveVisit(reader, options, plan, autoAssign)
  return assess(reader, prepared, undefined, undefined, assignment)
}

// Rank once on the first included visit. Keep the read cache local to this search.
export async function rankTeam(storage: Reader | Storage, options: Options, template: NormalizedPlan,
  startTime: string, autoAssign: string, lock: boolean) {
  const first = shiftPlan(template, startTime)
  let visit = await resolveVisit(storage, options, first, autoAssign)
  requireThat(visit.assignment, 'invalid_assignment')
  const ids = [...new Set([...visit.assignment.ids, ...visit.prepared.lines.map(line => line.resource)])]
  let resources: LockedCatalog['resources']
  if (lock) {
    requireThat('transaction' in storage, 'invalid_storage')
    const catalog = await storage.transaction(async tx => {
      await tx.lockKey('owner', options.actor)
      const services = [...visit.prepared.catalog.keys()]
      // Some adapters acquire the locks without returning catalog rows.
      // Keep fallback reads on that same transaction after the wait.
      return await tx.lock(ids, services) ?? {
        services: await tx.services(services), resources: await tx.resources(ids),
      }
    })
    visit = await resolveVisit(storage, options, first, autoAssign, catalog.services)
    resources = catalog.resources
    requireThat(ids.every(id => resources.has(id)) &&
      visit.prepared.lines.every(line => resources.has(line.resource)), 'catalog_changed', 409)
  } else {
    resources = await storage.resources(ids)
    requireThat(ids.every(key => resources.has(key)), 'unknown_resource_or_service', 404)
  }
  const { prepared, assignment } = visit
  requireThat(assignment, 'invalid_assignment')
  const reader = teamReader(storage, prepared.catalog, resources)
  const facts = await snapshot(reader, resources, prepared.from, prepared.to, prepared.options, undefined, assignment)
  return { reader, index: assignment.index, candidates: ranked(assignment, facts, resources) }
}

// Share only underlying reads within one search. Candidate-specific proposed
// allocations and owner counts are held by evaluateSeries, never in this cache.
function teamReader(storage: Reader, catalog: LockedCatalog['services'], resources: LockedCatalog['resources']): Reader {
  const team = [...resources.keys()]
  const windows = new Map<string, Busy[]>()
  let claims: Promise<Claim[]> | undefined
  return {
    claim: id => storage.claim(id),
    services: async () => catalog,
    async resources(ids) {
      const selected = subset(resources, ids)
      requireThat(selected, 'catalog_changed', 409)
      return selected
    },
    ownerClaims: (actor, now) => claims ??= storage.ownerClaims(actor, now),
    async busy(ids, from, to, now) {
      const key = from + ':' + to
      let rows = windows.get(key)
      if (!rows) {
        rows = await storage.busy(team, from, to, now)
        windows.set(key, rows)
      }
      return rows.filter(row => ids.includes(row.resource))
    },
  }
}
