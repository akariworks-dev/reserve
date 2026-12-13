import type { Service } from './plan.js'
import { id, requireThat } from './input.js'
export { fields, id, instant, requireThat, ReservationError } from './input.js'
export { durationFor } from './plan.js'

export const unique = (values: string[]) => [...new Set(values)].sort()

export function required(service: Service, resources: string[]) {
  return unique([...resources, ...service.requiredResources])
}

export function validateService(service: Service | undefined): asserts service is Service {
  requireThat(service?.active !== false && service, 'service_unavailable', 409)
  validateServiceShape(service)
}

export function validateServiceShape(service: Service) {
  requireThat(
    ['fixed', 'flexible', 'full-day'].includes(service.durationType) &&
      Number.isSafeInteger(service.duration) &&
      service.duration > 0 &&
      service.duration <= 1440 &&
      Array.isArray(service.requiredResources) &&
      service.requiredResources.length <= 32,
    'invalid_service',
  )
  service.requiredResources.forEach(id)
  if (service.durationOverride !== undefined) {
    const { min, max } = service.durationOverride ?? {}
    requireThat(
      service.durationType === 'fixed' &&
        Number.isSafeInteger(min) &&
        Number.isSafeInteger(max) &&
        min > 0 &&
        min <= max &&
        max <= 1440,
      'invalid_duration',
    )
  }
  for (const n of [service.bufferTimeBefore ?? 0, service.bufferTimeAfter ?? 0]) {
    requireThat(Number.isSafeInteger(n) && n >= 0 && n <= 1440, 'invalid_buffer')
  }
}
