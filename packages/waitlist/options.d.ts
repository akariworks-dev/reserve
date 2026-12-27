import type { BookingOptions } from '@akariworks/reserve/adapter'
import type { RequestContext } from '@akariworks/reserve'
import type { WebhookOptions } from '@akariworks/reserve-webhooks'
import type { WaitlistApi, WaitlistEntry, Join, Offer, Closed } from '@akariworks/reserve-contracts/waitlist'

export type OwnerQueue = Omit<WaitlistApi, 'get'> & { get(entryId: string): Promise<WaitlistEntry> }
export type QueueDiagnostic = {
  queue: string
  outcome: 'offered' | 'deferred' | 'no_start' | 'slot_taken' | 'error'
  headAgeMs?: number
  code?: string
}
export interface Waitlist {
  forOwner(owner: string, priority?: number): OwnerQueue
  match(input: Join): Promise<Offer | null>
  expire(input: { key: string; limit?: number }): Promise<Closed<'expired'>[]>
  poll(input?: { after?: string; limit?: number; diagnostics?: boolean }): Promise<{
    diagnostics?: QueueDiagnostic[]
    expired: Closed<'expired'>[]
    offers: Offer[]
    errors: { queue: string; code: string }[]
    after: string | null
  }>
  drain(input?: { limit?: number; signal?: AbortSignal }): Promise<Record<'delivered' | 'skipped' | 'retry' | 'stopped' | 'lost', number>>
}
export interface WaitlistOptions {
  scope: string
  reserve?: BookingOptions
  webhook?: Omit<WebhookOptions, 'name'>
  /** Trusted engine context for a new hold, conversion or release. The owner
   * comes from the queue. An explicit executor requires actForOwner. */
  context?: (owner: string, operation: 'match' | 'accept' | 'decline' | 'leave') =>
    Omit<RequestContext, 'scope' | 'principal' | 'owner'> &
    ({ principal?: never } | { principal: string; grants: { actForOwner: true } })
}
