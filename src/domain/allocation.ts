import type { ResolvedItem } from '../utilities/resolveReservationItems.js'

import { computeBlockedWindow } from '../utilities/slotUtils.js'

type Buffers = { bufferTimeAfter?: number; bufferTimeBefore?: number }

export function allocate(item: ResolvedItem, service: Buffers | undefined, fallback: number) {
  const { effectiveEnd, effectiveStart } = computeBlockedWindow(
    new Date(item.startTime),
    new Date(item.endTime),
    service?.bufferTimeBefore ?? fallback,
    service?.bufferTimeAfter ?? fallback,
  )
  return {
    blockedEnd: effectiveEnd,
    blockedStart: effectiveStart,
    guests: item.guestCount,
    resource: item.resource,
  }
}

/** Group only identical ranges. Taking the union across disjoint items would
 * turn two short appointments months apart into a months-long occupancy read. */
export function planAllocations(
  items: ResolvedItem[],
  services: Map<string, Buffers>,
  fallback: number,
) {
  const allocations = items.map((item, index) => ({
    ...allocate(item, services.get(String(item.service)), fallback),
    index,
  }))
  const groups = new Map<string, typeof allocations>()
  const byResource = new Map<string, typeof allocations>()
  for (const entry of allocations) {
    const id = String(entry.resource)
    const resourceItems = byResource.get(id) ?? []
    resourceItems.push(entry)
    byResource.set(id, resourceItems)
    const key = `${entry.blockedStart.getTime()}:${entry.blockedEnd.getTime()}`
    const group = groups.get(key) ?? []
    group.push(entry)
    groups.set(key, group)
  }
  return { byResource, groups }
}
