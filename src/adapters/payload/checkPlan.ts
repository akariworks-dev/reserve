import type { PayloadRequest } from 'payload'

import type { ResolvedReservationPluginConfig } from '../../types.js'
import type { ReserveDebug } from '../../utilities/reserveDebug.js'
import type { ResolvedItem } from '../../utilities/resolveReservationItems.js'
import type { Row } from './catalog.js'

import { checkAllocations } from '../../application/checkPlan.js'
import { calendarBudget } from '../../integrations/externalBusy.js'
import { readByIds } from './catalog.js'
import { readOccupancies } from './occupancy.js'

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
  const calendar = calendarBudget(config.externalBusyPolicy)
  return checkAllocations(items, services, config.defaultBufferTime, debug, (ids, start, end) =>
    readOccupancies(
      {
        blockingStatuses: config.statusMachine.blockingStatuses,
        calendar,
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
        windowEnd: end,
        windowStart: start,
      },
      ids,
      options.resources,
    ),
  )
}
