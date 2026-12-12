import type { CollectionBeforeChangeHook } from 'payload'

import { ValidationError } from 'payload'

import type { ID, Row } from '../../adapters/payload/catalog.js'
import type { ResolvedReservationPluginConfig } from '../../types.js'

import { checkBookingPolicies } from '../../adapters/payload/bookingPolicies.js'
import { readByIds, readSchedules } from '../../adapters/payload/catalog.js'
import { lockCatalog } from '../../adapters/payload/catalogLock.js'
import { checkPlan } from '../../adapters/payload/checkPlan.js'
import { lockResources } from '../../adapters/payload/lockResources.js'
import { line, serviceRules } from '../../adapters/payload/planInput.js'
import { InvalidPlan, planReservation } from '../../domain/reservationPlan.js'
import { resourceOffersService } from '../../domain/resource.js'
import { permitsWindow } from '../../domain/schedule.js'
import { computeEndTime } from '../../domain/time.js'
import { createReserveDebug } from '../../utilities/reserveDebug.js'
import { extractId, mergeResourceIds } from '../../utilities/resolveRequiredResources.js'
import { resolveReservationItems } from '../../utilities/resolveReservationItems.js'
import { schedulingConfig } from '../../utilities/tenantTimezone.js'
import { isPrivilegedUser } from '../../utilities/userRoles.js'
import { assertBookingPolicy } from '../reservations/bookingPolicy.js'

function unavailable(path: string, message: string): never {
  throw new ValidationError({ errors: [{ message, path }] })
}

/** Payload owns the transaction around the entire claim. Never take a
 * separate hold per pool, which could leave half a checkout reserved. */
export const validateHoldSlot =
  (base: ResolvedReservationPluginConfig): CollectionBeforeChangeHook =>
  async ({ context, data, operation, req }) => {
    if (context?.skipReservationHooks || operation !== 'create') {
      return data
    }
    const primary = extractId(data.resource)
    const serviceId = extractId(data.service)
    if (primary === undefined || serviceId === undefined || !data.startTime || !data.endTime) {
      return data
    }

    const config = await schedulingConfig(base, req)
    // Only the endpoint omits expiresAt. Imported rows may already have a deadline.
    const finish = () => {
      data.expiresAt ??= new Date(Date.now() + config.slotHolds.ttlMinutes * 60000).toISOString()
      return data
    }
    const { slugs } = config
    const rows = Array.isArray(data.items) ? (data.items as Row[]) : []
    if (config.slotHolds.multiStage && rows.length) {
      if (rows.length > config.maxPublicItems) {
        unavailable('items', 'Too many stages')
      }
      const serviceIds = [
        serviceId,
        ...rows.map((row) => extractId(row.service)).filter((id): id is ID => id !== undefined),
      ]
      const services = await readByIds(req.payload, slugs.services, serviceIds, req)
      try {
        const primaryStage = line(data)
        const plan = planReservation(
          primaryStage,
          rows.map((row) => line(row, primaryStage)),
          serviceRules(services),
          config,
        )
        await lockResources(
          req,
          slugs.resources,
          plan.lines.map((item) => item.resource),
        )
        await lockCatalog(req, slugs.services, services)
        await assertBookingPolicy({ config, guest: false, plan, publicActor: true, req, services })
        const conflict = await checkPlan(
          config,
          req,
          plan.lines,
          createReserveDebug(req.payload.logger, config.debug),
          { services },
        )
        if (conflict) {
          unavailable('items', conflict.reason ?? 'Slot is not available')
        }
        data.items = plan.lines
        data.startTime = plan.startTime
        data.endTime = plan.endTime
        return finish()
      } catch (error) {
        if (error instanceof InvalidPlan) {
          unavailable(error.path, error.message)
        }
        throw error
      }
    }
    const services = await readByIds(req.payload, slugs.services, [serviceId], req)
    const service = services.get(String(serviceId))
    if (!service || (config.enforceActive && service.active === false)) {
      unavailable('service', 'Service is unavailable')
    }
    const required =
      config.slotHolds.includeRequiredResources && Array.isArray(service.requiredResources)
        ? service.requiredResources.map(extractId)
        : []
    const ids = mergeResourceIds([primary], required)
    // Only the catalog may choose required pools. Legacy rows have no items.
    if (config.slotHolds.includeRequiredResources) {
      data.items = ids.slice(1).map((resource) => ({ resource }))
    }
    await lockResources(req, slugs.resources, ids)
    await lockCatalog(req, slugs.services, services)
    const resources = await readByIds(req.payload, slugs.resources, ids, req)
    for (const id of ids) {
      const row = resources.get(String(id))
      if (!row || (config.enforceActive && row.active === false)) {
        unavailable('resource', 'Resource is unavailable')
      }
    }
    if (
      config.enforceServiceMatch &&
      !isPrivilegedUser(req.user, config) &&
      !resourceOffersService(
        resources.get(String(primary)),
        serviceId,
        service.requiredResources,
        primary,
      )
    ) {
      unavailable('service', 'Resource does not offer this service')
    }
    const end = computeEndTime({
      durationType: (service.durationType ?? 'fixed') as 'fixed' | 'flexible' | 'full-day',
      endTime: new Date(data.endTime as string),
      serviceDuration: Number(service.duration),
      startTime: new Date(data.startTime as string),
      timeZone: config.timezone,
    }).endTime
    if (end.getTime() !== Date.parse(data.endTime as string)) {
      unavailable('endTime', 'Service duration changed')
    }
    if (config.enforceSchedule) {
      const schedules = await readSchedules(req.payload, slugs.schedules, ids, req)
      for (const id of ids) {
        if (
          !permitsWindow(
            schedules.get(String(id)) ?? [],
            new Date(data.startTime as string),
            new Date(data.endTime as string),
            service.durationType === 'full-day',
            config.timezone,
          )
        ) {
          unavailable('startTime', 'Required resource is outside its schedule')
        }
      }
    }

    if (config.bookingPolicies.length) {
      // The final booking always expands required resources, even when a
      // legacy single hold claims only the primary.
      const all = Array.isArray(service.requiredResources)
        ? service.requiredResources.map(extractId)
        : []
      checkBookingPolicies(
        config,
        mergeResourceIds([primary], all).map((resource) => ({
          endTime: end.toISOString(),
          guestCount: (data.guestCount as number | undefined) ?? 1,
          resource,
          service: serviceId,
          startTime: data.startTime as string,
        })),
      )
    }
    const conflict = await checkPlan(
      config,
      req,
      resolveReservationItems(data as Record<string, unknown>),
      createReserveDebug(req.payload.logger, config.debug),
      { resources, services },
    )
    if (conflict) {
      unavailable('startTime', conflict.reason ?? 'Slot is not available')
    }
    return finish()
  }
