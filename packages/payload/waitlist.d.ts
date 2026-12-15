import type { Config, Payload, PayloadRequest } from 'payload'
import type { Waitlist, WaitlistOptions } from '@akariworks/reserve-waitlist/adapter'
import type { WaitlistApi } from '@akariworks/reserve-contracts/waitlist'
import type { Options } from './index.js'

type Actor = { scope: string; principal: string; priority?: number }
export declare function createPayloadWaitlist(payload: Payload, options: Options & WaitlistOptions): Waitlist
export declare function waitlistPlugin(options: Options & Omit<WaitlistOptions, 'scope'> & {
  authorizeWaitlist(req: PayloadRequest, operation: keyof WaitlistApi): Actor | null | Promise<Actor | null>
}): (config: Config) => Config
