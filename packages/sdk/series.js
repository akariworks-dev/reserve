import { seriesOperations } from '@akariworks/reserve-contracts/series'
import { transport } from './transport.js'
export { ReserveApiError } from './transport.js'

export function createSeriesClient(options = {}) {
  const post = transport(options)
  return Object.fromEntries(seriesOperations.map(({ name, path }) => [name, post(path)]))
}
