import { waitlistOperations, type WaitlistApi } from '@akariworks/reserve-contracts/waitlist'
import { bindOperations } from './transport.js'

export { ReserveApiError } from './transport.js'
export type * from '@akariworks/reserve-contracts/waitlist'

export type WaitlistClient = {
  [K in keyof WaitlistApi]: (input: Parameters<WaitlistApi[K]>[0], signal?: AbortSignal) => ReturnType<WaitlistApi[K]>
}

export function createWaitlistClient(options: { baseURL?: string; fetch?: typeof fetch } = {}): WaitlistClient {
  return bindOperations(waitlistOperations, options) as WaitlistClient
}
