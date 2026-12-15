import type { WaitlistApi } from '@akariworks/reserve-contracts/waitlist'
export type * from '@akariworks/reserve-contracts/waitlist'
export { ReserveApiError } from './index.js'
export type WaitlistClient = {
  [K in keyof WaitlistApi]: (input: Parameters<WaitlistApi[K]>[0], signal?: AbortSignal) => ReturnType<WaitlistApi[K]>
}
export declare function createWaitlistClient(options?: { baseURL?: string; fetch?: typeof fetch }): WaitlistClient
