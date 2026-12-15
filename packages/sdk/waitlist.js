import { waitlistOperations } from '@akariworks/reserve-contracts/waitlist'
import { transport } from './transport.js'
export { ReserveApiError } from './transport.js'

export function createWaitlistClient(options = {}) {
  const post = transport(options)
  return Object.fromEntries(waitlistOperations.map(({ name, path }) => [name, post(path)]))
}
