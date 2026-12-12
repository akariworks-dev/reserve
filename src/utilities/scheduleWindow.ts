import type { PayloadRequest } from 'payload'

import type { ResolvedReservationPluginConfig } from '../types.js'

import { readSchedules } from '../adapters/payload/catalog.js'
import { permitsWindow } from '../domain/schedule.js'

export async function isWithinSchedule({
  config,
  end,
  fullDay = false,
  req,
  resourceId,
  start,
}: {
  config: Pick<ResolvedReservationPluginConfig, 'slugs' | 'timezone'>
  end?: Date
  fullDay?: boolean
  req: PayloadRequest
  resourceId: number | string
  start: Date
}): Promise<boolean> {
  const schedules = await readSchedules(req.payload, config.slugs.schedules, [resourceId], req)
  return permitsWindow(
    schedules.get(String(resourceId)) ?? [],
    start,
    end,
    fullDay,
    config.timezone,
  )
}
