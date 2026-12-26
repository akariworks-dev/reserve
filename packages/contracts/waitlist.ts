import type { BookingPlan, NormalizedPlan, Receipt } from './index.js'

export type StartWindow = {
  from: string
  to: string
  additionalRanges?: { from: string; to: string }[]
  serviceId: string
  guestCount?: number
  durationMinutes?: number
} & (
  | { resourceIds: string[]; resourceSets?: never }
  | { resourceSets: string[][]; resourceIds?: never }
)
export type Preference = { plan: BookingPlan; window?: never } | { window: StartWindow; plan?: never }
export type Join = Preference & { key: string }
export type EntryChange = { entryId: string; revision: number; key: string }
type Entry = { entryId: string; revision: number }
export type Waiting = Entry & Preference & { status: 'waiting' }
export type Offer = Entry & { status: 'offered'; plan: NormalizedPlan; expiresAt: number }
export type Accepted = Entry & { status: 'accepted'; plan: NormalizedPlan; booking: Receipt }
export type Closed<S extends 'expired' | 'declined' | 'withdrawn'> = Entry & Preference & { status: S }
export type WaitlistEntry = Waiting | Offer | Accepted | Closed<'expired' | 'declined' | 'withdrawn'>

export interface WaitlistApi {
  join(input: Join): Promise<Waiting>
  get(input: { entryId: string }): Promise<WaitlistEntry>
  accept(input: EntryChange): Promise<Accepted>
  decline(input: EntryChange): Promise<Closed<'declined'>>
  leave(input: EntryChange): Promise<Closed<'withdrawn'>>
}

export const waitlistOperations = Object.freeze(
  (['join', 'get', 'accept', 'decline', 'leave'] as const).map(name => Object.freeze({
    name, path: '/reserve/waitlist/' + name, success: name === 'join' ? 201 : 200,
  })),
)
