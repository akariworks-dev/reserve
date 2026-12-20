import type { DefinitionRef } from '@akariworks/reserve-contracts'
import type { Catalog, Reader } from './types.js'
import { validateCatalog } from './catalog.js'
import { maxPlannerResources } from './requirements.js'
import { flexibleDurationIssue, unique } from './rules.js'

export type CatalogOffering = DefinitionRef & {
  serviceIds: readonly string[]
  resourceIds: readonly string[]
}

export type CatalogIssue =
  | { severity: 'error'; code: 'unknown_service'; serviceId: string }
  | { severity: 'error'; code: 'unknown_resource'; resourceId: string }
  | ({ severity: 'error' } & NonNullable<ReturnType<typeof flexibleDurationIssue>>)
  | {
      severity: 'warning'
      code: 'too_many_resources'
      definition: DefinitionRef
      count: number
      limit: number
    }

// Overlay complete patch rows on the scoped catalog without acquiring write locks.
// Only current offerings and explicit patch references are reachable via the reader.
export async function checkCatalog(
  reader: Pick<Reader, 'services' | 'resources'>,
  offerings: readonly CatalogOffering[],
  maximum: number,
  input: Catalog = { services: [], resources: [] },
): Promise<CatalogIssue[]> {
  const patch = structuredClone(input)
  validateCatalog(patch)
  const issues: CatalogIssue[] = []
  const services = new Map(patch.services.map((s) => [s.id, s]))
  const serviceIds = unique([
    ...services.keys(),
    ...offerings.flatMap((o) => o.serviceIds),
    ...patch.resources.flatMap((r) => r.services ?? []),
  ])
  const missing = serviceIds.filter((id) => !services.has(id))
  if (missing.length) {
    for (const [id, service] of await reader.services(missing)) services.set(id, service)
  }
  for (const serviceId of serviceIds) {
    const service = services.get(serviceId)
    if (!service) {
      issues.push({ severity: 'error', code: 'unknown_service', serviceId })
      continue
    }
    const issue = flexibleDurationIssue(service, maximum)
    if (issue) issues.push({ severity: 'error', ...issue })
  }

  const pools = (id: string) => services.get(id)?.requiredResources ?? []
  const incoming = new Set(patch.resources.map((r) => r.id))
  const resourceIds = unique([
    ...offerings.flatMap((o) => o.resourceIds),
    ...serviceIds.flatMap(pools),
  ]).filter((id) => !incoming.has(id))
  if (resourceIds.length) {
    const existing = await reader.resources(resourceIds)
    for (const resourceId of resourceIds) {
      if (!existing.has(resourceId))
        issues.push({ severity: 'error', code: 'unknown_resource', resourceId })
    }
  }
  for (const { id, version, resourceIds, serviceIds } of offerings) {
    const count = new Set([...resourceIds, ...serviceIds.flatMap(pools)]).size
    if (count > maxPlannerResources) {
      issues.push({
        severity: 'warning',
        code: 'too_many_resources',
        definition: { id, version },
        count,
        limit: maxPlannerResources,
      })
    }
  }
  return issues
}
