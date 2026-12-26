import * as operations from './operations.js'
import { postgresContext } from './recurrence-postgres.js'

import type { JournalContext } from './context.js'
import type { PostgresObserver } from '@akariworks/reserve-postgres'
import type { Pool } from 'pg'
import type { SeriesApi } from '@akariworks/reserve-contracts/series'
export type * from '@akariworks/reserve-contracts/series'

export type SeriesContext = JournalContext & { pool: Pool; onTransaction?: PostgresObserver }
type Call<K extends keyof SeriesApi> =
  (context: SeriesContext, input: Parameters<SeriesApi[K]>[0]) => ReturnType<SeriesApi[K]>
export { installSeries } from './recurrence-postgres.js'
export { createSeriesHandler } from './http.js'

function bind<I, O>(operation: (context: ReturnType<typeof operations.seriesContext>, input: I) => Promise<O>) {
  return async (options: SeriesContext, input: I) => operation(operations.seriesContext(postgresContext(options)), input)
}
export const createSeries: Call<'create'> = bind(operations.createSeries)
export const getSeries: Call<'get'> = bind(operations.getSeries)
export const changeOccurrence: Call<'changeOccurrence'> = bind(operations.changeOccurrence)
export const previewCancellation: Call<'previewCancellation'> = bind(operations.previewCancellation)
export const cancelSeries: Call<'cancel'> = bind(operations.cancelSeries)
export const previewSeriesMove: Call<'previewMove'> = bind(operations.previewSeriesMove)
export const rescheduleSeries: Call<'reschedule'> = bind(operations.rescheduleSeries)
