import type { Receipt } from '@akariworks/reserve-contracts'
import type { Storage } from '@akariworks/reserve/storage'
import type { OwnerQueue, WaitlistOptions, Waitlist } from './options.js'
import type { WaitlistApi, WaitlistEntry, Waiting } from '@akariworks/reserve-contracts/waitlist'
export type { WaitlistOptions, Waitlist } from './options.js'
type Row = { state: WaitlistEntry; hold?: Receipt | null }
type Event = Pick<WaitlistEntry, 'entryId' | 'revision' | 'status'> & { eventId: string; expiresAt: number | null }
export interface Journal {
  store: Storage
  replay(actor: string, key: string): Promise<{ intent: object; receipt: unknown } | undefined>
  record(actor: string, key: string, intent: object, receipt: unknown): Promise<unknown>
  read(owner: string, entryId: string, lock: boolean): Promise<Row | undefined>
  insert(state: Waiting, owner: string, queue: string, priority: number, joined: number, due: number): Promise<unknown>
  save(state: WaitlistEntry, hold: Row['hold']): Promise<unknown>
  enqueue(event: Event): Promise<unknown>
  next(queue: string, now: number): Promise<{ owner: string; state: Waiting } | undefined>
  due(now: number, limit: number): Promise<Row[]>
  page(after: string, now: number, limit: number): Promise<{ queue: string; state: Waiting }[]>
  claim(now: number, until: number, token: string): Promise<{ event: Event; current: string; attempts: number } | undefined>
  finish(eventId: string, token: string, outcome: string, due: number | null): Promise<boolean>
}
export declare function bindWaitlist(options: WaitlistOptions,
  transaction: <T>(work: (tx: Journal) => Promise<T>) => Promise<T>): Waitlist
export declare function respond(request: Pick<Request, 'headers' | 'json'>,
  route: (typeof import('@akariworks/reserve-contracts/waitlist').waitlistOperations)[number],
  resolveOwner: (request: Pick<Request, 'headers' | 'json'>, name: keyof WaitlistApi) => OwnerQueue | null | Promise<OwnerQueue | null>,
  joined?: boolean): Promise<Response>
