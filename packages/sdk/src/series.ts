import { seriesOperations, type SeriesApi } from '@akariworks/reserve-contracts/series'
import { bindOperations, type ClientOptions, type OperationClient } from './transport.js'

export { ReserveApiError } from './transport.js'
export type * from '@akariworks/reserve-contracts/series'

export type SeriesClient = OperationClient<SeriesApi>

export function createSeriesClient(options: ClientOptions = {}): SeriesClient {
  return bindOperations(seriesOperations, options) as SeriesClient
}
