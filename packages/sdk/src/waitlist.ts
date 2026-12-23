import { waitlistOperations, type WaitlistApi } from '@akariworks/reserve-contracts/waitlist'
import { bindOperations, type ClientOptions, type OperationClient } from './transport.js'

export { ReserveApiError } from './transport.js'
export type * from '@akariworks/reserve-contracts/waitlist'

export type WaitlistClient = OperationClient<WaitlistApi>

export function createWaitlistClient(options: ClientOptions = {}): WaitlistClient {
  return bindOperations(waitlistOperations, options) as WaitlistClient
}
