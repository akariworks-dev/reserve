import { id } from '@akariworks/reserve-contracts'
import { configurationFields, setting } from './configuration.js'
import { compileHost } from './bindings.js'
import type { SeriesInput, prepareSeriesRequest } from './factory.js'
import type { ReserveOptions } from './types.js'

export { clockTime } from './domain/units.js'
export { ConfigurationError } from './configuration.js'
export { assertRequestFields } from './constraints.js'
export { createReservationEngine } from './factory.js'
export type { EngineOptions } from './types.js'

export function createReserveFactory(config: Omit<ReserveOptions, 'storage'>) {
  return compileHost(config).bind
}

// Request-only adapters have no administrative or worker surface.
export type BookingOptions = Omit<ReserveOptions, 'storage' | 'delivery'>
export function createBookingFactory(config: BookingOptions) {
  return createRequestFactories(config).booking
}

export function createRequestFactories(config: BookingOptions) {
  setting(!Object.hasOwn(config, 'delivery'), 'delivery', 'unknown_field')
  const { booking, series: prepare } = compileHost(config)
  function series(input: SeriesInput & { scope: string }): ReturnType<typeof prepareSeriesRequest> {
    configurationFields(input, '', ['scope', 'actor', 'timezone', 'providers', 'offering', 'requestPolicies'])
    id(input.scope)
    return prepare(input)
  }
  return { booking, series }
}
