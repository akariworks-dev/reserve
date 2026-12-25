import type { Resource } from '../types.js'
import type { PlannedLine, Service } from '../plan.js'

export function eligible(
  resource: Resource | undefined,
  line: Pick<PlannedLine, 'resource' | 'service' | 'role'>,
  service: Service,
): resource is Resource {
  if (
    !resource ||
    resource.active === false ||
    (line.role !== undefined && resource.role !== line.role)
  ) {
    return false
  }
  const offered = resource.services ?? []
  switch (resource.serviceAccess) {
    case 'none':
      return false
    case 'all':
      return true
    case 'selected':
      return offered.includes(line.service)
    case undefined:
      // Existing catalogs allow an unassigned resource or a required pool.
      return (
        !offered.length ||
        offered.includes(line.service) ||
        service.requiredResources.includes(line.resource)
      )
    default:
      return false
  }
}
