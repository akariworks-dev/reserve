import { seriesOperations, type SeriesApi } from '@akariworks/reserve-contracts/series'
import { bindOperations } from './transport.js'

export { ReserveApiError } from './transport.js'
export type * from '@akariworks/reserve-contracts/series'

export type SeriesClient = {
  [K in keyof SeriesApi]: (input: Parameters<SeriesApi[K]>[0], signal?: AbortSignal) => ReturnType<SeriesApi[K]>
}

export function createSeriesClient(options: { baseURL?: string; fetch?: typeof fetch } = {}): SeriesClient {
  return bindOperations(seriesOperations, options) as SeriesClient
}
