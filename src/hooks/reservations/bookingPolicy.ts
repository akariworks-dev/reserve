import type { CollectionBeforeChangeHook, PayloadRequest } from 'payload'

import { ValidationError } from 'payload'

import type { Row } from '../../adapters/payload/catalog.js'
import type { ReservationPlan } from '../../domain/reservationPlan.js'
import type { PluginT } from '../../translations/index.js'
import type { ResolvedReservationPluginConfig } from '../../types.js'

import { checkBookingPolicies } from '../../adapters/payload/bookingPolicies.js'
import { readByIds, readSchedules } from '../../adapters/payload/catalog.js'
import { resourceOffersService } from '../../domain/resource.js'
import { permitsWindow } from '../../domain/schedule.js'
import { resolveGuestBookingAllowed } from '../../utilities/guestBooking.js'
import { schedulingFieldsChanged } from '../../utilities/reservationChanges.js'
import { isPrivilegedUser } from '../../utilities/userRoles.js'

/**
 * Cap on `items[]` for public actors, first in the chain: every item costs
 * several reads, a lock write and a conflict check in the hooks after it, and
 * one anonymous request could carry hundreds.
 */
export const limitPublicItems =
  (config: ResolvedReservationPluginConfig): CollectionBeforeChangeHook =>
  ({ context, data, originalDoc, req }) => {
    if (context?.skipReservationHooks) {
      return data
    }
    const items = data?.items
    if (!Array.isArray(items) || items.length <= config.maxPublicItems) {
      return data
    }
    const publicActor =
      context?.publicBooking === true || (req.user != null && !isPrivilegedUser(req.user, config))
    // An unchanged items[] (a cancel on a larger staff-made booking) passes.
    if (
      !publicActor ||
      !schedulingFieldsChanged({
        data: { items },
        originalDoc: originalDoc as Record<string, unknown> | undefined,
      })
    ) {
      return data
    }
    throw new ValidationError({
      errors: [
        {
          message: `A booking can have at most ${config.maxPublicItems} items`,
          path: 'items',
        },
      ],
    })
  }

function reject(path: string, message: string): never {
  throw new ValidationError({ errors: [{ message, path }] })
}

/** Use the exact service records used to compute duration and requirements.
 * No document-level fallbacks or catalog lookups per item. */
export async function assertBookingPolicy({
  config,
  guest,
  plan,
  publicActor,
  req,
  services,
}: {
  config: ResolvedReservationPluginConfig
  guest: boolean
  plan: ReservationPlan
  publicActor: boolean
  req: PayloadRequest
  services: ReadonlyMap<string, Row>
}) {
  const { lines } = plan
  if (guest && !isPrivilegedUser(req.user, config)) {
    for (const { service } of lines) {
      if (!resolveGuestBookingAllowed(services.get(String(service)), config.allowGuestBooking)) {
        reject('guest', (req.t as PluginT)('reservation:errorGuestNotAllowed'))
      }
    }
  }
  if (
    publicActor &&
    plan.implicitPrimary &&
    Date.parse(plan.endTime) - Date.parse(plan.startTime) > config.maxFlexibleDuration * 60_000
  ) {
    reject(
      'items',
      `items[] span more than ${config.maxFlexibleDuration} minutes. List the primary resource with its own startTime`,
    )
  }

  const ids = [...new Set(lines.map((item) => item.resource))]
  const resources =
    config.enforceActive || publicActor
      ? await readByIds(req.payload, config.slugs.resources, ids, req)
      : undefined
  const schedules =
    publicActor && config.enforceSchedule
      ? await readSchedules(req.payload, config.slugs.schedules, ids, req)
      : undefined
  const now = Date.now()
  for (const [i, item] of lines.entries()) {
    const prefix = lines.length > 1 ? `items.${i}.` : ''
    const key = String(item.resource)
    const service = services.get(String(item.service))!
    const resource = resources?.get(key)
    if (publicActor && !resource) {
      reject(prefix + 'resource', 'Resource not found')
    }
    if (config.enforceActive) {
      if (service.active === false) {
        reject(
          prefix + 'service',
          (req.t as PluginT)('reservation:errorServiceInactive', {
            name: typeof service.name === 'string' ? service.name : String(item.service),
          }),
        )
      }
      if (!resource || resource.active === false) {
        reject(
          prefix + 'resource',
          (req.t as PluginT)('reservation:errorResourceInactive', {
            name: typeof resource?.name === 'string' ? resource.name : String(item.resource),
          }),
        )
      }
    }
    if (!publicActor) {
      continue
    }
    const start = new Date(item.startTime)
    if (start.getTime() < now) {
      reject(prefix + 'startTime', 'startTime cannot be in the past')
    }
    if (
      config.enforceServiceMatch &&
      !resourceOffersService(resource, item.service, service.requiredResources, item.resource)
    ) {
      reject(prefix + 'service', 'This resource does not offer the selected service')
    }
    if (
      schedules &&
      !permitsWindow(
        schedules.get(key) ?? [],
        start,
        new Date(item.endTime),
        service.durationType === 'full-day',
        config.timezone,
      )
    ) {
      reject(prefix + 'startTime', "The requested time is outside the resource's schedule")
    }
  }
  checkBookingPolicies(config, lines)
}
