import type { ReservationStage } from '../../contracts.js'
import type { ServiceRule } from '../../domain/reservationPlan.js'
import type { DurationType } from '../../types.js'
import type { ID, Row } from './catalog.js'

import { InvalidPlan } from '../../domain/reservationPlan.js'
import { extractId } from '../../utilities/resolveReservationItems.js'

export function serviceRules(rows: Map<string, Row>) {
  const rules = new Map<string, ServiceRule>()
  for (const [id, service] of rows) {
    const required = Array.isArray(service.requiredResources) ? service.requiredResources : []
    rules.set(id, {
      duration: Number(service.duration ?? 0),
      durationType: (service.durationType ?? 'fixed') as DurationType,
      requiredResources: required.map(extractId).filter((r): r is ID => r !== undefined),
    })
  }
  return rules
}

export function line(row: Row, parent?: ReservationStage): ReservationStage {
  const resource = extractId(row.resource)
  const service = extractId(row.service) ?? parent?.service
  if (resource === undefined || service === undefined) {
    throw new InvalidPlan(parent ? 'items' : 'resource', 'A resource and service are required')
  }
  return {
    endTime: row.endTime as string | undefined,
    guestCount: (row.guestCount as number | undefined) ?? parent?.guestCount ?? 1,
    resource,
    service,
    startTime: (row.startTime ?? parent?.startTime) as string,
  }
}
