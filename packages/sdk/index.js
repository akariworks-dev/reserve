import { mapOperations } from '@akariworks/reserve-contracts'
import { transport } from './transport.js'
export { ReserveApiError } from './transport.js'

export function createReserveClient(options = {}) {
  const post = transport(options)
  return mapOperations(({ path }) => post(path))
}
