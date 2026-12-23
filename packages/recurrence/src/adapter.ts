import { ReservationError } from '@akariworks/reserve-contracts'
import { previewWithReader } from './recurrence-availability.js'
import { SeriesRuleError } from './recurrence-preview.js'
import {
  seriesContext, createSeries, getSeries, changeOccurrence, previewCancellation,
  cancelSeries, previewSeriesMove, rescheduleSeries,
} from './operations.js'

import type { Busy, BookingStorage } from '@akariworks/reserve/storage'
import type { Receipt } from '@akariworks/reserve-contracts'
import type { SeriesApi, SeriesCreated } from '@akariworks/reserve-contracts/series'
import type { JournalContext } from './context.js'

type Edit = Awaited<ReturnType<SeriesApi['changeOccurrence' | 'cancel' | 'reschedule']>>
type Replay<T> = { matches: boolean; receipt: T } | undefined
export interface SeriesJournal {
  store: BookingStorage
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
export type { Edit, Replay }

type Prepared = ReturnType<typeof seriesContext>

type Handlers = {
  [K in keyof SeriesApi]: (context: Prepared,
    input: Parameters<SeriesApi[K]>[0]) => ReturnType<SeriesApi[K]>
}

const operations: Handlers = {
  preview: (context, input) => context.transaction(true, ({ store }) =>
    previewWithReader(context.options, input, store)),
  create: createSeries, get: getSeries, changeOccurrence, previewCancellation,
  cancel: cancelSeries, previewMove: previewSeriesMove, reschedule: rescheduleSeries,
}

export function executeSeries<K extends keyof SeriesApi>(
  context: JournalContext & {
    transaction<T>(readOnly: boolean, work: (journal: SeriesJournal) => Promise<T>): Promise<T>
  },
  operation: K,
  input: Parameters<SeriesApi[K]>[0],
): ReturnType<SeriesApi[K]>
export async function executeSeries<K extends keyof SeriesApi>(
  context: Parameters<typeof seriesContext>[0], operation: K, input: Parameters<SeriesApi[K]>[0],
) {
  if (!Object.hasOwn(operations, operation)) throw new ReservationError('not_found', 404)
  return executePreparedSeries(seriesContext(context), operation, input)
}

export function executePreparedSeries<K extends keyof SeriesApi>(
  context: Prepared, operation: K, input: Parameters<SeriesApi[K]>[0],
): ReturnType<SeriesApi[K]>
export async function executePreparedSeries<K extends keyof SeriesApi>(
  context: Parameters<Handlers[K]>[0], operation: K, input: Parameters<SeriesApi[K]>[0],
) {
  if (!Object.hasOwn(operations, operation)) throw new ReservationError('not_found', 404)
  try {
    return await operations[operation](context, input)
  } catch (error) {
    if (error instanceof SeriesRuleError) throw error.toReservationError()
    throw error
  }
}
