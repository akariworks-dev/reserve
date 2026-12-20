import type { Pool } from 'pg'
import type { withPostgresTransaction } from '@akariworks/reserve-postgres'
import type { WaitlistApi } from '@akariworks/reserve-contracts/waitlist'
import type { OwnerQueue, WaitlistOptions, Waitlist } from './options.js'
export type { OwnerQueue, WaitlistOptions, Waitlist } from './options.js'
export type * from '@akariworks/reserve-contracts/waitlist'

export declare function installWaitlist(pool: Pool): Promise<void>
export declare function createWaitlist(options: WaitlistOptions & { pool: Pool }): Waitlist
export declare function waitlistOwnerInTransaction(
  tx: Parameters<Parameters<typeof withPostgresTransaction>[1]>[0],
  options: Omit<WaitlistOptions, 'webhook'> & { owner: string },
): Pick<OwnerQueue, 'get' | 'accept'>
export declare function createWaitlistHandler(options: {
  basePath?: string
  resolveOwner(request: Request, operation: keyof WaitlistApi): OwnerQueue | null | Promise<OwnerQueue | null>
}): (request: Request) => Promise<Response>
