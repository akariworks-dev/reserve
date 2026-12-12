import type { ResolvedReservationPluginConfig } from '../types.js'

import { offerEndpoint } from './offerEndpoint.js'

export const createCheckAvailabilityEndpoint = (config: ResolvedReservationPluginConfig) =>
  offerEndpoint(config, 'availability')
