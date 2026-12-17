import type { Pool } from 'pg'
import type { withPostgresTransaction } from '@akariworks/reserve-postgres'
import type { RequestContext, ReserveOptions } from '@akariworks/reserve'
import type { WebhookOptions } from '@akariworks/reserve-webhooks'
import type { WaitlistApi, WaitlistEntry, Join, Offer, Closed } from '@akariworks/reserve-contracts/waitlist'
export type * from '@akariworks/reserve-contracts/waitlist'

export type OwnerQueue = Omit<WaitlistApi, 'get'> & { get(entryId: string): Promise<WaitlistEntry> }
export interface Waitlist {
  forOwner(owner: string, priority?: number): OwnerQueue
  match(input: Join): Promise<Offer | null>
  expire(input: { key: string; limit?: number }): Promise<Closed<'expired'>[]>
  poll(input?: { after?: string; limit?: number }): Promise<{
    expired: Closed<'expired'>[]
    offers: Offer[]
    errors: { queue: string; code: string }[]
    after: string | null
  }>
  drain(input?: { limit?: number }): Promise<Record<'delivered' | 'skipped' | 'retry' | 'stopped' | 'lost', number>>
}
export interface WaitlistOptions {
  scope: string
  reserve?: Omit<ReserveOptions, 'storage'>
  webhook?: Omit<WebhookOptions, 'name'>
  context?: (owner: string) => Omit<RequestContext, 'scope' | 'principal' | 'owner'>
}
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
