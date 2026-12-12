import type { Busy, DayAvailability, ResourceAvailability } from '../contracts.js'
export type { ResourceAvailability } from '../contracts.js'
import type { Endpoint, Payload, PayloadRequest } from 'payload'

import type {
  ExternalBusyInterval,
  GetExternalBusy,
  ResolvedReservationPluginConfig,
} from '../types.js'

import { readByIds, readSchedules } from '../adapters/payload/catalog.js'
import { readOccupancies } from '../adapters/payload/occupancy.js'
import { resolveResourceDay } from '../domain/schedule.js'
import {
  createReserveDebug,
  NOOP_RESERVE_DEBUG,
  type ReserveDebug,
} from '../utilities/reserveDebug.js'
import { readCookie } from '../utilities/tenantFilter.js'
import { getEffectiveTenantTimezone } from '../utilities/tenantTimezone.js'
import {
  addDaysToDayKey,
  combineDayKeyAndTime,
  getDayKeyInTimezone,
} from '../utilities/timezoneUtils.js'
import { isPrivilegedUser } from '../utilities/userRoles.js'

const MAX_RANGE_MS = 90 * 86_400_000

export async function buildResourceAvailability(params: {
  blockingStatuses: string[]
  debug?: ReserveDebug
  defaultBufferTime?: number
  end: Date
  getExternalBusy?: GetExternalBusy
  /** Slot-holds slug; omit to ignore holds (i.e. when `slotHolds` is off). */
  holdsSlug?: string
  payload: Payload
  req?: PayloadRequest
  reservationSlug: string
  resourceId: number | string
  resourceSlug: string
  scheduleSlug: string
  serviceSlug?: string
  start: Date
  timeZone: string
}): Promise<null | ResourceAvailability> {
  const {
    blockingStatuses,
    debug,
    end,
    getExternalBusy,
    holdsSlug,
    payload,
    req,
    reservationSlug,
    resourceId,
    resourceSlug,
    scheduleSlug,
    start,
    timeZone,
  } = params
  const trace = debug ?? NOOP_RESERVE_DEBUG

  // depth 1 so `services` are populated (their `requiredResources` come back as ids)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const resource = await (payload.findByID as any)({
    id: resourceId,
    collection: resourceSlug,
    depth: 1,
    req,
  }).catch(() => null)
  if (!resource) {
    return null
  }
  const quantity = (resource?.quantity as number) ?? 1
  const capacityMode =
    (resource?.capacityMode as 'per-guest' | 'per-reservation') ?? 'per-reservation'

  const schedules =
    (await readSchedules(payload, scheduleSlug, [resourceId], req)).get(String(resourceId)) ?? []

  const days: DayAvailability[] = []
  const startKey = getDayKeyInTimezone(start, timeZone)
  const lastKey = getDayKeyInTimezone(new Date(end.getTime() - 1), timeZone)
  for (let date = startKey; date <= lastKey; date = addDaysToDayKey(date, 1)) {
    const shiftWindows: DayAvailability['shiftWindows'] = []
    const timeOff: DayAvailability['timeOff'] = []

    const { exception: dayException, windows } = resolveResourceDay(schedules, date, timeZone)
    if (dayException) {
      const dayStart = combineDayKeyAndTime(date, '00:00', timeZone)
      const dayEnd = new Date(combineDayKeyAndTime(date, '23:59', timeZone).getTime() + 59_999)
      timeOff.push({
        type: dayException.type,
        end: dayEnd.toISOString(),
        reason: dayException.reason,
        start: dayStart.toISOString(),
      })
    } else {
      for (const range of windows) {
        shiftWindows.push({ end: range.end.toISOString(), start: range.start.toISOString() })
      }
    }

    days.push({ date, shiftWindows, timeOff })
  }

  // Resources this resource's services ALSO require (e.g. a shared chair pool).
  // A slot isn't truly bookable if any of these is at capacity, even when the
  // resource itself is free — so the calendar reflects real availability.
  const poolIds = new Set<string>()
  for (const svc of (resource?.services as Array<Record<string, unknown>>) ?? []) {
    const reqs = (typeof svc === 'object' ? (svc.requiredResources as unknown[]) : []) ?? []
    for (const rr of reqs) {
      const id: number | string | undefined =
        typeof rr === 'object' && rr !== null
          ? (rr as { id?: number | string }).id
          : (rr as number | string)
      if (id != null && String(id) !== String(resourceId)) {
        poolIds.add(String(id))
      }
    }
  }

  const resources = await readByIds(payload, resourceSlug, [...poolIds], req)
  resources.set(String(resourceId), resource)
  const snapshots = await readOccupancies(
    {
      blockingStatuses,
      defaultBufferTime: params.defaultBufferTime,
      holdsSlug,
      payload,
      req,
      reservationSlug,
      resourceSlug,
      servicesSlug: params.serviceSlug ?? 'services',
      windowEnd: end,
      windowStart: start,
    },
    [...resources.keys()],
    resources,
  )
  const busyFor = (id: string): Busy =>
    snapshots.get(id)!.occupancies.map((o) => ({
      end: o.blockedEnd.toISOString(),
      start: o.blockedStart.toISOString(),
      units: o.units,
    }))
  const busy = busyFor(String(resourceId))
  const requiredPools = [...poolIds]
    .filter((id) => snapshots.has(id))
    .map((id) => ({
      busy: busyFor(id),
      quantity: snapshots.get(id)!.quantity,
    }))

  // External busy — display only (enforcement lives in checkAvailability).
  // Fail-open: a resolver error must never break the grid.
  let external: ExternalBusyInterval[] = []
  if (getExternalBusy && req) {
    try {
      external = (await getExternalBusy({ end, req, resourceId, start })).filter(
        (iv) => !isNaN(Date.parse(iv.start)) && !isNaN(Date.parse(iv.end)),
      )
    } catch (err) {
      trace.dbg('error', { err, resourceId, where: 'getExternalBusy' })
      external = []
    }
  }

  return { busy, capacityMode, days, external, quantity, requiredPools, timeZone }
}

export function createResourceAvailabilityEndpoint(
  config: ResolvedReservationPluginConfig,
): Endpoint {
  return {
    handler: async (req) => {
      // The grid data (every reservation's busy window) is staff/admin-only —
      // same gate as customer search.
      if (!req.user) {
        return Response.json({ error: 'Unauthorized' }, { status: 401 })
      }
      if (!isPrivilegedUser(req.user, config)) {
        return Response.json({ error: 'Forbidden' }, { status: 403 })
      }
      const dbg = createReserveDebug(req.payload.logger, config.debug)

      const url = new URL(req.url!)
      const resource = url.searchParams.get('resource')
      const start = url.searchParams.get('start')
      const end = url.searchParams.get('end')

      if (!resource || !start || !end) {
        return Response.json(
          { error: 'Missing required query params: resource, start, end' },
          { status: 400 },
        )
      }

      const startDate = new Date(start)
      const endDate = new Date(end)
      if (isNaN(startDate.getTime()) || isNaN(endDate.getTime())) {
        return Response.json({ error: 'Invalid start/end date' }, { status: 400 })
      }
      if (endDate <= startDate) {
        return Response.json({ error: 'end must be after start' }, { status: 400 })
      }
      // Unbounded ranges turn the per-day resolution loop into a CPU sink
      if (endDate.getTime() - startDate.getTime() > MAX_RANGE_MS) {
        return Response.json({ error: 'Date range too large (max 90 days)' }, { status: 400 })
      }

      // Authorization boundary. Delegating to collection access here is what
      // makes owner-mode ownership AND multi-tenant isolation apply — the four
      // reads inside buildResourceAvailability deliberately stay privileged so
      // the busy grid stays complete (see the spec, A4). depth:0 is required:
      // at depth 1 an access-denied `services` relationship populates as null
      // and the requiredResources loop throws on `typeof null === 'object'`.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const permitted = await (req.payload.findByID as any)({
        id: resource,
        collection: config.slugs.resources,
        depth: 0,
        overrideAccess: false,
        req,
      }).catch(() => null)

      if (!permitted) {
        dbg.dbg('response', { endpoint: 'resource-availability', reason: 'resource_not_found' })
        return Response.json({ error: 'Resource not found' }, { status: 404 })
      }

      // In multiTenant mode, resolve day-boundaries in the SELECTED tenant's zone
      // (tenant timezone → global → UTC). Degrades to the global zone for plain
      // installs: no tenant relationship on reservations / no tenant cookie ⇒ no
      // DB read, same output as before.
      const reservationsCollection = req.payload.config.collections?.find(
        (c) => c.slug === config.slugs.reservations,
      )
      const timeZone = await getEffectiveTenantTimezone({
        globalTimezone: config.timezone,
        payload: req.payload,
        req,
        scopedCollection: reservationsCollection as { fields?: unknown[] } | undefined,
        tenantField: config.multiTenant.tenantField,
        tenantId: readCookie(req.headers?.get('cookie'), config.multiTenant.cookieName),
        timezoneField: config.multiTenant.timezoneField,
      })

      dbg.dbg('request', { end, endpoint: 'resource-availability', resource, start, timeZone })

      const result = await buildResourceAvailability({
        blockingStatuses: config.statusMachine.blockingStatuses,
        debug: dbg,
        defaultBufferTime: config.defaultBufferTime,
        end: endDate,
        getExternalBusy: config.getExternalBusy,
        holdsSlug: config.slotHolds.enabled ? config.slugs.holds : undefined,
        payload: req.payload,
        req,
        reservationSlug: config.slugs.reservations,
        resourceId: resource,
        resourceSlug: config.slugs.resources,
        scheduleSlug: config.slugs.schedules,
        serviceSlug: config.slugs.services,
        start: startDate,
        timeZone,
      })

      if (!result) {
        dbg.dbg('response', { endpoint: 'resource-availability', reason: 'resource_not_found' })
        return Response.json({ error: 'Resource not found' }, { status: 404 })
      }

      dbg.dbg('response', {
        dayCount: result.days.length,
        endpoint: 'resource-availability',
        externalCount: result.external.length,
      })
      return Response.json(result)
    },
    method: 'get',
    path: '/reserve/resource-availability',
  }
}
