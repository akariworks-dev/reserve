import { bindQueue, compileQueue } from './operations.js'
import type { Receipt } from '@akariworks/reserve-contracts'
import type { BookingStorage } from '@akariworks/reserve/storage'
import type { WaitlistOptions, Waitlist } from './options.js'
import type { WaitlistEntry, Waiting } from '@akariworks/reserve-contracts/waitlist'
export type { WaitlistOptions, Waitlist } from './options.js'
type Row = { state: WaitlistEntry; hold?: Receipt | null }
type Event = Pick<WaitlistEntry, 'entryId' | 'revision' | 'status'> & { eventId: string; expiresAt: number | null }
export interface Journal {
  store: BookingStorage
  replay(actor: string, key: string): Promise<{ intent: object; receipt: unknown } | undefined>
  record(actor: string, key: string, intent: object, receipt: unknown): Promise<unknown>
  read(owner: string, entryId: string, lock: boolean): Promise<Row | undefined>
  insert(state: Waiting, owner: string, queue: string, priority: number, joined: number, due: number): Promise<unknown>
  save(state: WaitlistEntry, hold: Row['hold']): Promise<unknown>
  enqueue(event: Event): Promise<unknown>
  next(queue: string, now: number): Promise<{ owner: string; state: Waiting; joinedAt?: number } | undefined>
  due(now: number, limit: number): Promise<Row[]>
  page(after: string, now: number, limit: number): Promise<{ queue: string; state: Waiting }[]>
  claim(now: number, until: number, token: string): Promise<{ event: Event; current: string; attempts: number } | undefined>
  /** Only the current token may finish. For 'interrupted', undo the claim's
   * attempt increment and keep this revision pending at the supplied due time. */
  finish(eventId: string, token: string, outcome: string, due: number | null): Promise<boolean>
}
export { respond } from './http.js'

export function bindWaitlist(options: WaitlistOptions,
  transaction: <T>(work: (tx: Journal) => Promise<T>) => Promise<T>): Waitlist {
  return bindQueue(options, transaction)
}

/** Compile booking rules once, then bind the authorized scope and journal per request. */
export function createWaitlistFactory(config: Omit<WaitlistOptions, 'scope'>) {
  const bind = compileQueue(config)
  return (scope: string, transaction: Parameters<typeof bindWaitlist>[1]): Waitlist =>
    bind(scope, transaction)
}
