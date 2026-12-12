import type { Payload, PayloadRequest, Where } from 'payload'

import type { Occupancy } from '../../domain/capacity.js'
import type { CapacityMode, GetExternalBusy } from '../../types.js'
import type { ReserveDebug } from '../../utilities/reserveDebug.js'
import type { ResolvedItem } from '../../utilities/resolveReservationItems.js'
import type { ID, Row } from './catalog.js'

import { capacityProfile, unitsFor } from '../../domain/capacity.js'
import { resolveReservationItems } from '../../utilities/resolveReservationItems.js'
import { computeBlockedWindow, doRangesOverlap } from '../../utilities/slotUtils.js'
import { readByIds } from './catalog.js'

export type LoadedOccupancy = {
  capacityMode: CapacityMode
  occupancies: Occupancy[]
  peak?: ReturnType<typeof capacityProfile>
  quantity: number
  sources: { external: number; fetched: number; holds: number; sibling: number }
}

export type OccupancyQuery = {
  blockingStatuses: string[]
  debug?: ReserveDebug
  defaultBufferTime?: number
  excludeHoldToken?: string
  excludeReservationId?: ID
  getExternalBusy?: GetExternalBusy
  holdsSlug?: string
  payload: Payload
  req?: PayloadRequest
  reservationSlug: string
  resourceSlug: string
  servicesSlug: string
  siblingItems?: ResolvedItem[]
  windowEnd: Date
  windowStart: Date
}

export function buildOverlapQuery(params: {
  blockingStatuses: string[]
  effectiveEnd: Date
  effectiveStart: Date
  excludeReservationId?: ID
  resourceId: ID
}): Where {
  return overlapWhere(params, { equals: params.resourceId })
}

function overlapWhere(
  {
    blockingStatuses,
    effectiveEnd,
    effectiveStart,
    excludeReservationId,
  }: Omit<Parameters<typeof buildOverlapQuery>[0], 'resourceId'>,
  match: { equals: ID } | { in: ID[] },
): Where {
  const conditions: Where[] = [
    { status: { in: blockingStatuses } },
    { startTime: { less_than: effectiveEnd.toISOString() } },
    { endTime: { greater_than: effectiveStart.toISOString() } },
    { or: [{ resource: match }, { 'items.resource': match }] },
  ]
  if (excludeReservationId !== undefined) {
    conditions.push({ id: { not_equals: excludeReservationId } })
  }
  return { and: conditions }
}

/**
 * A snapshot is local to one query or transaction attempt. Read the union once,
 * then project each document onto its actual item windows. Never issue concurrent
 * operations against a shared MongoDB transaction.
 */
export async function readOccupancies(
  params: OccupancyQuery,
  resourceIds: ID[],
  catalog?: Map<string, Row>,
) {
  const { debug, defaultBufferTime = 0, holdsSlug, payload, req, windowEnd, windowStart } = params
  const resources = catalog ?? (await readByIds(payload, params.resourceSlug, resourceIds, req))
  const snapshots = new Map<string, LoadedOccupancy>()
  for (const id of resourceIds) {
    const resource = resources.get(String(id))
    if (!resource) {
      throw new Error('Cannot check capacity for a missing resource')
    }
    snapshots.set(String(id), {
      capacityMode: (resource.capacityMode as CapacityMode) ?? 'per-reservation',
      occupancies: [],
      quantity: (resource.quantity as number) ?? 1,
      sources: { external: 0, fetched: 0, holds: 0, sibling: 0 },
    })
  }
  // Both sources store raw times. A neighbour can still overlap solely through
  // its own buffer (service fields are capped at 1439 minutes).
  const margin = Math.max(1440, defaultBufferTime) * 60_000
  const effectiveStart = new Date(windowStart.getTime() - margin)
  const effectiveEnd = new Date(windowEnd.getTime() + margin)
  const match = { in: resourceIds }
  const coarseWhere = overlapWhere({ ...params, effectiveEnd, effectiveStart }, match)
  const options = { depth: 0, limit: 0, req }
  const { docs } = await payload.find({
    ...options,
    collection: params.reservationSlug,
    where: coarseWhere,
  })
  const entries: { item: ResolvedItem; source: 'fetched' | 'holds' | 'sibling' }[] = []
  function collect(rows: Row[], source: 'fetched' | 'holds') {
    for (const row of rows) {
      for (const item of resolveReservationItems(row, { lenient: true })) {
        if (snapshots.has(String(item.resource)) && item.endTime) {
          entries.push({ item, source })
        }
      }
    }
  }
  collect(docs as Row[], 'fetched')
  for (const item of params.siblingItems ?? []) {
    if (item.endTime && snapshots.has(String(item.resource))) {
      entries.push({ item, source: 'sibling' })
    }
  }
  if (holdsSlug) {
    // Discover the optional array on the registered collection. Public helpers
    // receive a collection slug and must also work with the legacy schema.
    const hasItems = payload.collections?.[holdsSlug]?.config?.fields.some(
      (field) => field.type === 'array' && field.name === 'items',
    )
    const { docs: holds } = await payload.find({
      ...options,
      collection: holdsSlug,
      where: {
        and: [
          hasItems
            ? { or: [{ resource: match }, { 'items.resource': match }] }
            : { resource: match },
          { expiresAt: { greater_than: new Date().toISOString() } },
          { startTime: { less_than: effectiveEnd.toISOString() } },
          { endTime: { greater_than: effectiveStart.toISOString() } },
          ...(params.excludeHoldToken ? [{ token: { not_equals: params.excludeHoldToken } }] : []),
        ],
      },
    })
    collect(holds as Row[], 'holds')
  }
  const ids = [
    ...new Set(entries.flatMap(({ item }) => (item.service === undefined ? [] : [item.service]))),
  ]
  let services: Map<string, Row>
  try {
    services = await readByIds(payload, params.servicesSlug, ids, req)
  } catch (err) {
    debug?.dbg('error', { err, serviceId: ids[0], where: 'bufferFor' })
    payload.logger.error({
      err,
      msg: 'payload-reserve: could not read service buffers, refusing the availability check',
    })
    throw err
  }
  for (const id of ids) {
    if (!services.has(String(id))) {
      debug?.dbg('error', { serviceId: id, where: 'bufferFor' })
      payload.logger.warn(
        `payload-reserve: a blocking reservation references service ${String(id)}, which no longer exists; its buffer times are treated as 0`,
      )
    }
  }
  for (const { item, source } of entries) {
    const snapshot = snapshots.get(String(item.resource))!
    const service = services.get(String(item.service))
    const { effectiveEnd: blockedEnd, effectiveStart: blockedStart } = computeBlockedWindow(
      new Date(item.startTime),
      new Date(item.endTime),
      service ? ((service.bufferTimeBefore as number) ?? defaultBufferTime) : 0,
      service ? ((service.bufferTimeAfter as number) ?? defaultBufferTime) : 0,
    )
    if (!doRangesOverlap(windowStart, windowEnd, blockedStart, blockedEnd)) {
      continue
    }
    snapshot.occupancies.push({
      blockedEnd,
      blockedStart,
      units: unitsFor(snapshot.capacityMode, item.guestCount),
    })
    snapshot.sources[source]++
  }
  for (const resourceId of resourceIds) {
    const snapshot = snapshots.get(String(resourceId))!
    const { capacityMode, quantity, sources } = snapshot
    debug?.dbg('check', {
      blockingReservations: docs.length,
      candidateEnd: windowEnd.toISOString(),
      candidateStart: windowStart.toISOString(),
      capacityMode,
      coarseWhere,
      quantity,
      resourceId,
    })
    if (holdsSlug) {
      debug?.dbg('check_holds', { activeHolds: sources.holds, resourceId })
    }
    if (params.getExternalBusy && req) {
      try {
        const intervals = await params.getExternalBusy({
          end: windowEnd,
          req,
          resourceId,
          start: windowStart,
        })
        for (const iv of intervals) {
          const blockedStart = new Date(iv.start)
          const blockedEnd = new Date(iv.end)
          if (blockedStart < blockedEnd) {
            snapshot.occupancies.push({ blockedEnd, blockedStart, units: quantity })
            sources.external++
          }
        }
      } catch (err) {
        debug?.dbg('error', { err, resourceId, where: 'getExternalBusy' })
        payload.logger.warn({
          err,
          msg: `payload-reserve: getExternalBusy failed for resource ${String(resourceId)}; external busy intervals are being ignored for this check`,
        })
      }
    }
    snapshot.peak = capacityProfile(snapshot.occupancies)
  }
  return snapshots
}

export async function loadOccupancy(params: { resourceId: ID } & OccupancyQuery) {
  const snapshots = await readOccupancies(params, [params.resourceId])
  return snapshots.get(String(params.resourceId))!
}
