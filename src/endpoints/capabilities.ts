import type { Endpoint } from 'payload'

import type { ResolvedReservationPluginConfig } from '../types.js'

import { RESERVE_API_VERSION, type ReserveCapabilities } from '../contracts.js'

/** Only public protocol features. No customer data, policy settings,
 * private collection names or per-user authorization decisions. */
export function createCapabilitiesEndpoint(config: ResolvedReservationPluginConfig): Endpoint {
  const { slotHolds: holds } = config
  const body: ReserveCapabilities = {
    apiVersion: RESERVE_API_VERSION,
    bookingCommands: Boolean(config.bookingCommands),
    holds: holds.enabled && {
      includeRequiredResources: holds.includeRequiredResources,
      multiStage: holds.multiStage,
      requireAuth: holds.requireAuth,
      ttlMinutes: holds.ttlMinutes,
    },
    maxPublicItems: config.maxPublicItems,
    reservationsSlug: config.slugs.reservations,
    reservationVersioning: config.reservationVersioning ?? false,
  }
  return {
    handler: () => Response.json(body, { headers: { 'Cache-Control': 'no-store' } }),
    method: 'get',
    path: '/reserve/capabilities',
  }
}
