import type { Journal, WaitlistOptions, Waitlist } from './adapter.js'

export type EntryEvent = Parameters<Journal['enqueue']>[0]
export type NativeJournal = Omit<Journal, 'insert' | 'save' | 'enqueue'> & {
  tryNext: Journal['next']
  insert(event: EntryEvent, ...args: Parameters<Journal['insert']>): Promise<void>
  save(event: EntryEvent, ...args: Parameters<Journal['save']>): Promise<void>
}

export declare function bindQueue(options: WaitlistOptions,
  transaction: <T>(work: (tx: NativeJournal) => Promise<T>) => Promise<T>): Waitlist
export declare function bindQueue(options: WaitlistOptions,
  transaction: Parameters<typeof import('./adapter.js').bindWaitlist>[1],
  write: <K extends 'insert' | 'save'>(tx: Journal, method: K, event: EntryEvent,
    ...args: Parameters<Journal[K]>) => Promise<void>): Waitlist
