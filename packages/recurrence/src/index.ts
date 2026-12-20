import { previewAvailability as preview } from './recurrence-availability.js'
import * as operations from './operations.js'
import { postgresContext } from './recurrence-postgres.js'

import type { Settings, JournalContext } from './context.js'
import type { Pool } from 'pg'
import type { Reader } from '@akariworks/reserve/storage'
import type { SeriesApi } from '@akariworks/reserve-contracts/series'
export type * from '@akariworks/reserve-contracts/series'

export type SeriesContext = JournalContext & { pool: Pool }
type Call<K extends keyof SeriesApi, Context = SeriesContext> =
  (context: Context, input: Parameters<SeriesApi[K]>[0]) => ReturnType<SeriesApi[K]>
export { previewSeries } from './recurrence-preview.js'
export const previewAvailability: Call<'preview', Settings & { storage: Reader }> = preview
export { installSeries } from './recurrence-postgres.js'
export { createSeriesHandler } from './http.js'

function bind<I, O>(operation: (context: ReturnType<typeof postgresContext>, input: I) => O) {
  return (options: SeriesContext, input: I) => operation(postgresContext(options), input)
}
export const createSeries: Call<'create'> = bind(operations.createSeries)
export const getSeries: Call<'get'> = bind(operations.getSeries)
export const changeOccurrence: Call<'changeOccurrence'> = bind(operations.changeOccurrence)
export const previewCancellation: Call<'previewCancellation'> = bind(operations.previewCancellation)
export const cancelSeries: Call<'cancel'> = bind(operations.cancelSeries)
export const previewSeriesMove: Call<'previewMove'> = bind(operations.previewSeriesMove)
export const rescheduleSeries: Call<'reschedule'> = bind(operations.rescheduleSeries)
