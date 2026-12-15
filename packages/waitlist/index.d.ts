import type { Pool } from 'pg'
import type { BookingPlan, NormalizedPlan, Receipt, RequestContext, ReserveOptions } from '@akariworks/reserve'

type Entry = { entryId: string; revision: number; plan: NormalizedPlan }
type Waiting = Entry & { status: 'waiting' }
type Expired = Entry & { status: 'expired' }
type Withdrawn = Entry & { status: 'withdrawn' }
type Declined = Entry & { status: 'declined' }
type Accepted = Entry & { status: 'accepted'; booking: Receipt }
export type Offer = Entry & { status: 'offered'; expiresAt: number }
export type WaitlistEntry = Waiting | Offer | Accepted | Declined | Withdrawn | Expired
type Change = { entryId: string; revision: number; key: string }
type Request = { key: string; plan: BookingPlan }

export interface OwnerQueue {
  join(input: Request): Promise<Waiting>
  get(entryId: string): Promise<WaitlistEntry>
  accept(input: Change): Promise<Accepted>
  decline(input: Change): Promise<Declined>
  leave(input: Change): Promise<Withdrawn>
}

export interface Waitlist {
  forOwner(owner: string, priority?: number): OwnerQueue
  match(input: Request): Promise<Offer | null>
  expire(input: { key: string; limit?: number }): Promise<Expired[]>
  poll(input?: { after?: string; limit?: number }): Promise<{
    expired: Expired[]
    offers: Offer[]
    errors: { queue: string; code: string }[]
    after: string | null
  }>
}

export declare function installWaitlist(pool: Pool): Promise<void>
export declare function createWaitlist(options: {
  pool: Pool
  scope: string
  reserve?: Omit<ReserveOptions, 'storage'>
  context?: (owner: string) => Omit<RequestContext, 'scope' | 'principal' | 'owner'>
}): Waitlist
