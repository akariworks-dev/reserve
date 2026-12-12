import type { Payload, PayloadRequest } from 'payload'

import type { Row } from '../adapters/payload/catalog.js'
import type { LoadedOccupancy } from '../adapters/payload/occupancy.js'
import type { EmptyReason } from '../contracts.js'
import type { DurationType, ExternalBusyPolicy, GetExternalBusy } from '../types.js'
import type { ResolvedItem } from '../utilities/resolveReservationItems.js'

import { readByIds, readSchedules } from '../adapters/payload/catalog.js'
import { loadOccupancy, readOccupancies } from '../adapters/payload/occupancy.js'
import { evaluateCapacity, peakUnits } from '../domain/capacity.js'
import { resolveResourceDay } from '../domain/schedule.js'
import { candidates } from '../domain/time.js'
import { NOOP_RESERVE_DEBUG, type ReserveDebug } from '../utilities/reserveDebug.js'
import { addMinutes, computeBlockedWindow, intersectIntervals } from '../utilities/slotUtils.js'
import { endOfDayInTimezone } from '../utilities/timezoneUtils.js'

export type { EmptyReason } from '../contracts.js'

export async function checkAvailability(params: {
  blockingStatuses: string[]
  bufferAfter: number
  bufferBefore: number
  /** Optional tracer — emits check/check_result/error lines when enabled. */
  debug?: ReserveDebug
  defaultBufferTime?: number
  endTime: Date
  /** Token of the hold being converted into this booking — never self-blocks. */
  excludeHoldToken?: string
  excludeReservationId?: number | string
  /** External busy resolver (calendar sync etc.) — intervals block the whole resource. */
  externalBusyPolicy?: ExternalBusyPolicy
  getExternalBusy?: GetExternalBusy
  guestCount: number
  /** Slug of the slot-holds collection; omit to ignore holds entirely. */
  holdsSlug?: string
  payload: Payload
  /** Occupancy already loaded for a window covering this candidate (read path). */
  preloaded?: LoadedOccupancy
  req: PayloadRequest
  reservationSlug: string
  resourceId: number | string
  resourceSlug: string
  servicesSlug: string
  /** Other items from the same booking — counted as occupancy (review A5). */
  siblingItems?: ResolvedItem[]
  startTime: Date
}): Promise<{
  available: boolean
  currentCount: number
  reason?: string
  totalCapacity: number
}> {
  const { bufferAfter, bufferBefore, debug, endTime, guestCount, resourceId, startTime } = params

  const trace = debug ?? NOOP_RESERVE_DEBUG

  // Candidate window expanded by its own buffers
  const { effectiveEnd: candidateEnd, effectiveStart: candidateStart } = computeBlockedWindow(
    startTime,
    endTime,
    bufferBefore,
    bufferAfter,
  )

  const snapshot =
    params.preloaded ??
    (await loadOccupancy({
      ...params,
      windowEnd: candidateEnd,
      windowStart: candidateStart,
    }))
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

export type OfferQuery = {
  blockingStatuses: string[]
  date: Date | string
  /** Optional tracer — emits per-stage slot-generation lines when enabled. */
  debug?: ReserveDebug
  defaultBufferTime?: number
  /** Skip the service/resource `active` short-circuits when explicitly `false`. */
  enforceActive?: boolean
  /**
   * A reservation to leave out of the occupancy count — the one being MOVED.
   * A reschedule that asks "which starts are on offer?" must not be told that
   * its own current window is taken, or no move shorter than the service
   * duration can ever be offered. Same contract as `checkAvailability`.
   */
  excludeReservationId?: number | string
  /** External busy resolver (calendar sync etc.) — intervals block the whole resource. */
  externalBusyPolicy?: ExternalBusyPolicy
  getExternalBusy?: GetExternalBusy
  guestCount?: number
  /**
   * Slug of the slot-holds collection; omit to ignore holds entirely.
   *
   * Load-bearing, not optional polish: without it every read-path caller
   * (`/reserve/availability`, `/reserve/slots`, the reservation form's slot
   * picker) advertises a held slot as FREE, and the customer who clicks it is
   * rejected by the write path — which DOES count holds — as a 409. Pass it
   * whenever `slotHolds.enabled`.
   */
  holdsSlug?: string
  payload: Payload
  req: PayloadRequest
  reservationSlug: string
  resourceId?: number | string
  resourceIds?: Array<number | string>
  resourceSlug: string
  scheduleSlug: string
  serviceId: number | string
  serviceSlug: string
  timeZone?: string
}

export async function getAvailableSlots(
  params: OfferQuery,
): Promise<{ reason?: EmptyReason; slots: Array<{ end: Date; start: Date }> }> {
  const service = await readByIds(
    params.payload,
    params.serviceSlug,
    [params.serviceId],
    params.req,
  )
  return listOffers(params, service.get(String(params.serviceId)))
}

/** Internal entry point for endpoints which already loaded requiredResources. */
export async function listOffers(
  params: OfferQuery,
  service?: Row,
  knownResources?: Map<string, Row>,
): Promise<{ reason?: EmptyReason; slots: Array<{ end: Date; start: Date }> }> {
  const { date, defaultBufferTime = 0, payload, req, serviceId, timeZone: tz = 'UTC' } = params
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
  const resources = knownResources ?? (await readByIds(payload, params.resourceSlug, ids, req))
  for (const id of ids) {
    const resource = resources.get(String(id))
    if (!resource) {
      return empty('no_windows')
    }
    if (params.enforceActive !== false && resource.active === false) {
      return empty('resource_inactive')
    }
  }
  const schedules = await readSchedules(payload, params.scheduleSlug, ids, req)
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
  const snapshots = await readOccupancies(
    {
      ...params,
      debug: trace,
      servicesSlug: params.serviceSlug,
      windowEnd: addMinutes(windowEnd, bufferAfter),
      windowStart: addMinutes(ranges[0].start, -bufferBefore),
    },
    ids,
    resources,
  )
  const slots = []
  let candidatesGenerated = 0
  for (const slot of candidates(ranges, durationType, duration, tz)) {
    candidatesGenerated++
    let available = true
    for (const resourceId of ids) {
      const result = await checkAvailability({
        ...params,
        bufferAfter,
        bufferBefore,
        debug: trace,
        endTime: slot.end,
        guestCount: params.guestCount ?? 1,
        preloaded: snapshots.get(String(resourceId)),
        resourceId,
        servicesSlug: params.serviceSlug,
        startTime: slot.start,
      })
      if (!result.available) {
        available = false
        break
      }
    }
    if (available) {
      slots.push(slot)
    }
  }
  trace.dbg('result', {
    candidatesAvailable: slots.length,
    candidatesGenerated,
    returnedCount: slots.length,
  })
  if (!slots.length) {
    return empty(candidatesGenerated ? 'all_slots_taken' : 'window_too_short')
  }
  return { slots }
}
