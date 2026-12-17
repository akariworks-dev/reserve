import { requireThat } from '@akariworks/reserve-contracts'
import { assignmentFor, ranked, snapshot, shiftPlan, prepare, assess } from '@akariworks/reserve/series-support'

// Resolve the assignment from the prepared definition, including after a lock wait.
async function resolveVisit(reader, options, plan, autoAssign, services) {
  const prepared = await prepare(reader, plan, options, undefined, services)
  return { prepared, assignment: assignmentFor(prepared, autoAssign) }
}

export async function assessVisit(reader, options, template, startTime, autoAssign) {
  const plan = shiftPlan(template, startTime)
  const { prepared, assignment } = await resolveVisit(reader, options, plan, autoAssign)
  return assess(reader, prepared, undefined, undefined, assignment)
}

// Rank once on the first included visit. Keep the read cache local to this search.
export async function rankTeam(storage, options, template, startTime, autoAssign, lock) {
  const first = shiftPlan(template, startTime)
  let visit = await resolveVisit(storage, options, first, autoAssign)
  const ids = [...new Set([...visit.assignment.ids, ...visit.prepared.lines.map(line => line.resource)])]
  let resources
  if (lock) {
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
  const reader = teamReader(storage, prepared.catalog, resources)
  const facts = await snapshot(reader, resources, prepared.from, prepared.to, prepared.options, undefined, assignment)
  return { reader, index: assignment.index, candidates: ranked(assignment, facts, resources) }
}

// Share only underlying reads within one search. Candidate-specific proposed
// allocations and owner counts are held by evaluateSeries, never in this cache.
function teamReader(storage, catalog, resources) {
  const team = [...resources.keys()]
  const windows = new Map()
  let claims
  return {
    services: async () => catalog,
    resources: async ids => new Map(ids.map(key => [key, resources.get(key)])),
    ownerClaims: (actor, now) => claims ??= storage.ownerClaims(actor, now),
    async busy(ids, from, to, now) {
      const key = from + ':' + to
      if (!windows.has(key)) windows.set(key, await storage.busy(team, from, to, now))
      return windows.get(key).filter(row => ids.includes(row.resource))
    },
  }
}
