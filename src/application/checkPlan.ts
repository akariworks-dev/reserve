import type { ResolvedItem } from '../domain/model.js'
import type { ReserveDebug } from '../utilities/reserveDebug.js'
import type { OccupancyReader, Row } from './ports.js'

import { planAllocations } from '../domain/allocation.js'
import { evaluateCapacity, peakUnits, unitsFor } from '../domain/capacity.js'

export async function checkAllocations(
  items: ResolvedItem[],
  services: Map<string, Row>,
  defaultBufferTime: number,
  debug: ReserveDebug,
  read: OccupancyReader,
) {
  const { byResource, groups } = planAllocations(items, services, defaultBufferTime)
  for (const group of groups.values()) {
    const snapshots = await read(
      group.map((a) => a.resource),
      group[0].blockedStart,
      group[0].blockedEnd,
    )
    for (const entry of group) {
      const { blockedEnd, blockedStart, guests, index, resource } = entry
      const { capacityMode, occupancies, peak, quantity, sources } = snapshots.get(
        String(resource),
      )!
      const siblings = byResource
        .get(String(resource))!
        .filter((a) => a !== entry)
        .map((a) => ({ ...a, units: unitsFor(capacityMode, a.guests) }))
      const currentUnits =
        !siblings.length && peak
          ? peak(blockedStart, blockedEnd)
          : peakUnits([...occupancies, ...siblings], blockedStart, blockedEnd)
      const { available, candidateUnits, reason } = evaluateCapacity(
        capacityMode,
        quantity,
        guests,
        currentUnits,
      )
      debug.dbg('check_result', {
        available,
        candidateUnits,
        currentUnits,
        occupancySources: { ...sources, sibling: siblings.length },
        quantity,
        resourceId: resource,
      })
      const details = { available, index, resourceId: resource, startTime: items[index].startTime }
      debug.dbg('conflict_check', details)
      if (!available) {
        debug.dbg('conflict_reject', { ...details, reason })
        return { index, reason }
      }
    }
  }
  return null
}
