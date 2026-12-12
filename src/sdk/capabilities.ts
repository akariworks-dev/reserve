import { RESERVE_API_VERSION, type ReserveCapabilities } from '../contracts.js'

export class ReserveProtocolError extends Error {
  constructor() {
    super(
      'Incompatible reservation server. Expected adapter contract version ' +
        String(RESERVE_API_VERSION),
    )
    this.name = 'ReserveProtocolError'
  }
}

/** Accept additive fields within the supported version. */
export function readCapabilities(value: unknown): ReserveCapabilities {
  if (!value || typeof value !== 'object') {
    throw new ReserveProtocolError()
  }
  const response = value as ReserveCapabilities
  const { holds, maxPublicItems, reservationsSlug, reservationVersioning } = response
  if (
    response.apiVersion !== RESERVE_API_VERSION ||
    typeof response.bookingCommands !== 'boolean' ||
    !Number.isSafeInteger(maxPublicItems) ||
    maxPublicItems < 1 ||
    typeof reservationsSlug !== 'string' ||
    !reservationsSlug ||
    (reservationVersioning !== false &&
      reservationVersioning !== 'optional' &&
      reservationVersioning !== 'required') ||
    (holds !== false &&
      (!holds ||
        typeof holds !== 'object' ||
        typeof holds.multiStage !== 'boolean' ||
        typeof holds.requireAuth !== 'boolean' ||
        typeof holds.includeRequiredResources !== 'boolean' ||
        !Number.isFinite(holds.ttlMinutes) ||
        holds.ttlMinutes <= 0))
  ) {
    throw new ReserveProtocolError()
  }
  return response
}
