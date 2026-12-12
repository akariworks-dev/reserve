import type { ResolvedReservationPluginConfig } from '../types.js'

import { offerEndpoint } from './offerEndpoint.js'

export const createGetSlotsEndpoint = (config: ResolvedReservationPluginConfig) =>
  offerEndpoint(config, 'slots')
