import type { Busy, Storage } from '@akariworks/reserve'
import type { Receipt } from '@akariworks/reserve-contracts'
import type { SeriesApi, SeriesCreated } from '@akariworks/reserve-contracts/series'
import type { SeriesContext } from './index.js'

type Edit = Awaited<ReturnType<SeriesApi['changeOccurrence' | 'cancel' | 'reschedule']>>
type Replay<T> = { matches: boolean; receipt: T } | undefined
export interface SeriesJournal {
  store: Storage
  creation(key: string, intent: object): Promise<Replay<SeriesCreated>>
  saveCreation(key: string, intent: object, result: SeriesCreated): Promise<unknown>
  load(seriesId: string, lock: boolean): Promise<{
    intent: object; receipt: SeriesCreated; revision: number; baseline: Map<number, Receipt>
  } | undefined>
  change(seriesId: string, key: string, intent: object): Promise<Replay<Edit>>
  saveChange(seriesId: string, key: string, intent: object, result: Edit): Promise<unknown>
  resources(ids: string[]): Promise<string[]>
  busy(ids: string[], from: number, to: number, now: number, pending: Set<string>): Promise<Busy[]>
}
export declare function executeSeries<K extends keyof SeriesApi>(
  context: Omit<SeriesContext, 'pool'> & {
    transaction<T>(readOnly: boolean, work: (journal: SeriesJournal) => Promise<T>): Promise<T>
  },
  operation: K,
  input: Parameters<SeriesApi[K]>[0],
): ReturnType<SeriesApi[K]>
