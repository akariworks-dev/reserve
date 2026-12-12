import type { Payload, PayloadRequest } from 'payload'

import type { EmptyReason } from '../../contracts.js'
import type { BookingPolicy } from '../../domain/bookingPolicies.js'
import type { ExternalBusyPolicy, GetExternalBusy } from '../../types.js'
import type { ResolvedItem } from '../../utilities/resolveReservationItems.js'
import type { Row } from './catalog.js'
import type { LoadedOccupancy } from './occupancy.js'

import { evaluateSnapshot, findOffers } from '../../application/availability.js'
import { NOOP_RESERVE_DEBUG, type ReserveDebug } from '../../utilities/reserveDebug.js'
import { computeBlockedWindow } from '../../utilities/slotUtils.js'
import { readByIds, readSchedules } from './catalog.js'
import { loadOccupancy, readOccupancies } from './occupancy.js'
export type { EmptyReason } from '../../contracts.js'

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
  return evaluateSnapshot(snapshot, candidateStart, candidateEnd, guestCount, resourceId, trace)
}

export type OfferQuery = {
  blockingStatuses: string[]
  bookingPolicies?: readonly BookingPolicy[]
  date: Date | string
  /** Optional tracer — emits per-stage slot-generation lines when enabled. */
  debug?: ReserveDebug
  defaultBufferTime?: number
  earliestStart?: number
  /** Skip the service/resource `active` short-circuits when explicitly `false`. */
  enforceActive?: boolean
  enforceServiceMatch?: boolean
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
  return findOffers(
    { ...params, nowMs: Date.now() },
    service,
    {
      resources: (ids) =>
        knownResources
          ? Promise.resolve(knownResources)
          : readByIds(params.payload, params.resourceSlug, ids, params.req),
      schedules: (ids) => readSchedules(params.payload, params.scheduleSlug, ids, params.req),
    },
    (ids, windowStart, windowEnd, resources) =>
      readOccupancies(
        { ...params, servicesSlug: params.serviceSlug, windowEnd, windowStart },
        ids,
        resources,
      ),
  )
}
