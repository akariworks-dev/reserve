import type { PayloadRequest } from 'payload'

import type { Row } from '../adapters/payload/catalog.js'
import type { ResolvedReservationPluginConfig } from '../types.js'
import type { ReserveDebug } from '../utilities/reserveDebug.js'
import type { ResolvedItem } from '../utilities/resolveReservationItems.js'

import { readByIds } from '../adapters/payload/catalog.js'
import { readOccupancies } from '../adapters/payload/occupancy.js'
import { planAllocations } from '../domain/allocation.js'
import { evaluateCapacity, peakUnits, unitsFor } from '../domain/capacity.js'

/** Called only after locking the resources on the write transaction. */
export async function checkPlan(
  config: ResolvedReservationPluginConfig,
  req: PayloadRequest,
  items: ResolvedItem[],
  debug: ReserveDebug,
  options: {
    excludeReservationId?: number | string
    resources?: Map<string, Row>
    services?: Map<string, Row>
  },
) {
  const { slugs } = config
  const services =
    options.services ??
    (await readByIds(
      req.payload,
      slugs.services,
      items.flatMap((i) => (i.service === undefined ? [] : [i.service])),
      req,
    ))
  const { byResource, groups } = planAllocations(items, services, config.defaultBufferTime)
  for (const group of groups.values()) {
    const snapshots = await readOccupancies(
      {
        blockingStatuses: config.statusMachine.blockingStatuses,
        debug,
        defaultBufferTime: config.defaultBufferTime,
        excludeReservationId: options.excludeReservationId,
        externalBusyPolicy: config.externalBusyPolicy,
        getExternalBusy: config.getExternalBusy,
        holdsSlug: config.slotHolds.enabled ? slugs.holds : undefined,
        payload: req.payload,
        req,
        reservationSlug: slugs.reservations,
        resourceSlug: slugs.resources,
        servicesSlug: slugs.services,
        windowEnd: group[0].blockedEnd,
        windowStart: group[0].blockedStart,
      },
      group.map((a) => a.resource),
      options.resources,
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
