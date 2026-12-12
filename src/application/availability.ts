import type { EmptyReason, ResourceID } from '../contracts.js'
import type { BookingPolicy } from '../domain/bookingPolicies.js'
import type { DurationType } from '../domain/model.js'
import type { CatalogRepository, LoadedOccupancy, OccupancyReader, Row } from './ports.js'

import { deniedBy } from '../domain/bookingPolicies.js'
import { evaluateCapacity, peakUnits } from '../domain/capacity.js'
import { resourceOffersService } from '../domain/resource.js'
import { resolveResourceDay } from '../domain/schedule.js'
import { candidates } from '../domain/time.js'
import { NOOP_RESERVE_DEBUG, type ReserveDebug } from '../utilities/reserveDebug.js'
import { addMinutes, computeBlockedWindow, intersectIntervals } from '../utilities/slotUtils.js'
import { endOfDayInTimezone } from '../utilities/timezoneUtils.js'

export function evaluateSnapshot(
  snapshot: LoadedOccupancy,
  candidateStart: Date,
  candidateEnd: Date,
  guestCount: number,
  resourceId: ResourceID,
  trace: ReserveDebug,
) {
  const { capacityMode, occupancies, quantity, sources } = snapshot
  const currentUnits =
    snapshot.peak?.(candidateStart, candidateEnd) ??
    peakUnits(occupancies, candidateStart, candidateEnd)
  const { candidateUnits, ...decision } = evaluateCapacity(
    capacityMode,
    quantity,
    guestCount,
    currentUnits,
  )
  trace.dbg('check_result', {
    available: decision.available,
    candidateUnits,
    currentUnits,
    occupancySources: sources,
    quantity,
    resourceId,
  })
  return decision
}

type OfferRequest = {
  bookingPolicies?: readonly BookingPolicy[]
  date: Date | string
  debug?: ReserveDebug
  defaultBufferTime?: number
  earliestStart?: number
  enforceActive?: boolean
  enforceServiceMatch?: boolean
  guestCount?: number
  nowMs: number
  resourceId?: ResourceID
  resourceIds?: ResourceID[]
  serviceId: ResourceID
  timeZone?: string
}

export async function findOffers(
  params: OfferRequest,
  service: Row | undefined,
  catalog: CatalogRepository,
  read: OccupancyReader,
): Promise<{ reason?: EmptyReason; slots: Array<{ end: Date; start: Date }> }> {
  const { date, defaultBufferTime = 0, serviceId, timeZone: tz = 'UTC' } = params
  const ids = params.resourceIds?.length
    ? params.resourceIds
    : params.resourceId !== undefined
      ? [params.resourceId]
      : []
  const trace = (params.debug ?? NOOP_RESERVE_DEBUG).child({ resourceIds: ids, serviceId })
  trace.dbg('input', { date, guestCount: params.guestCount ?? 1, timeZone: tz })
  const empty = (reason: EmptyReason) => {
    trace.dbg('empty', { reason })
    return { reason, slots: [] }
  }
  if (!ids.length) {
    return empty('no_resource_ids')
  }
  if (!service || (params.enforceActive !== false && service.active === false)) {
    return empty('service_inactive')
  }
  const duration = (service.duration as number) ?? 60
  const durationType = (service.durationType as DurationType) ?? 'fixed'
  const bufferBefore = (service.bufferTimeBefore as number) ?? defaultBufferTime
  const bufferAfter = (service.bufferTimeAfter as number) ?? defaultBufferTime
  trace.dbg('service', { bufferAfter, bufferBefore, duration, durationType })
  const resources = await catalog.resources(ids)
  for (const id of ids) {
    const resource = resources.get(String(id))
    if (!resource) {
      return empty('no_windows')
    }
    if (params.enforceActive !== false && resource.active === false) {
      return empty('resource_inactive')
    }
    if (
      params.enforceServiceMatch &&
      !resourceOffersService(resource, serviceId, service.requiredResources, id)
    ) {
      return empty('service_not_offered')
    }
  }
  const schedules = await catalog.schedules(ids)
  let ranges: Array<{ end: Date; start: Date }> | undefined
  for (const resourceId of ids) {
    const rows = schedules.get(String(resourceId)) ?? []
    const day = resolveResourceDay(rows, date, tz)
    trace.dbg('schedules', { resourceId, rowsFound: rows.length })
    if (!day.constrained) {
      trace.dbg('skip', { reason: 'no_active_schedules', resourceId })
      continue
    }
    if (day.exception) {
      trace.dbg('skip', {
        matchedException: day.exception,
        reason: 'date_excepted',
        resourceId,
        scheduleId: day.scheduleId,
      })
    }
    trace.dbg('windows', { resourceId, windowCount: day.windows.length, windows: day.windows })
    ranges = ranges ? intersectIntervals(ranges, day.windows) : day.windows
  }
  if (!ranges) {
    return empty('no_windows')
  }
  if (!ranges.length) {
    return empty('empty_intersection')
  }
  const last = ranges[ranges.length - 1]
  const windowEnd = durationType === 'full-day' ? endOfDayInTimezone(last.start, tz) : last.end
  if (params.earliestStart !== undefined && windowEnd.getTime() <= params.earliestStart) {
    return empty('past')
  }
  const snapshots = await read(
    ids,
    addMinutes(ranges[0].start, -bufferBefore),
    addMinutes(windowEnd, bufferAfter),
    resources,
  )
  const slots = []
  let candidatesGenerated = 0
  let past = false
  let policyDenied = false
  for (const slot of candidates(ranges, durationType, duration, tz)) {
    if (params.earliestStart !== undefined && slot.start.getTime() < params.earliestStart) {
      past = true
      continue
    }
    candidatesGenerated++
    let available = true
    for (const resourceId of ids) {
      const { effectiveEnd, effectiveStart } = computeBlockedWindow(
        slot.start,
        slot.end,
        bufferBefore,
        bufferAfter,
      )
      const result = evaluateSnapshot(
        snapshots.get(String(resourceId))!,
        effectiveStart,
        effectiveEnd,
        params.guestCount ?? 1,
        resourceId,
        trace,
      )
      if (!result.available) {
        available = false
        break
      }
    }
    if (available) {
      if (
        params.bookingPolicies?.length &&
        deniedBy(
          params.bookingPolicies,
          ids.map((resource) => ({
            endTime: slot.end.toISOString(),
            guestCount: params.guestCount ?? 1,
            resource,
            service: serviceId,
            startTime: slot.start.toISOString(),
          })),
          tz,
          params.nowMs,
        )
      ) {
        policyDenied = true
        continue
      }
      slots.push(slot)
    }
  }
  trace.dbg('result', {
    candidatesAvailable: slots.length,
    candidatesGenerated,
    returnedCount: slots.length,
  })
  if (!slots.length) {
    if (policyDenied) {
      return empty('policy_denied')
    }
    return empty(candidatesGenerated ? 'all_slots_taken' : past ? 'past' : 'window_too_short')
  }
  return { slots }
}
