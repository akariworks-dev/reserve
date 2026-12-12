import { APIError } from 'payload'

import type { ReservationStage } from '../../contracts.js'
import type { ResolvedReservationPluginConfig } from '../../types.js'

import { deniedBy, PolicyFailure } from '../../domain/bookingPolicies.js'

export class PolicyDenied extends APIError {
  constructor(readonly policy: string) {
    super('Booking rejected by policy', 422, { policy })
  }
}

export class PolicyUnavailable extends APIError {
  constructor(readonly policy: string) {
    super('Booking policy unavailable', 503)
  }
}

export function checkBookingPolicies(
  config: ResolvedReservationPluginConfig,
  lines: readonly Required<ReservationStage>[],
) {
  try {
    const code = deniedBy(config.bookingPolicies, lines, config.timezone, Date.now())
    if (code) {
      throw new PolicyDenied(code)
    }
  } catch (error) {
    if (error instanceof PolicyFailure) {
      throw new PolicyUnavailable(error.policy)
    }
    throw error
  }
}
