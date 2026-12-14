import type { Pool } from 'pg'
import type { Reader, ReserveOptions, RequestContext } from '@akariworks/reserve'
import type { SeriesApi, SeriesRule, SeriesSlot } from '@akariworks/reserve-contracts/series'
export type * from '@akariworks/reserve-contracts/series'

type Settings = Pick<ReserveOptions, 'clock' | 'plugins' | 'policies' | 'definitions' | 'rules'> &
  Pick<RequestContext, 'timezone' | 'providers' | 'offering'> & { actor: string }
export type SeriesContext = Settings & Pick<ReserveOptions, 'outbox' | 'transitionPolicies'> & { scope: string; pool: Pool }
type Call<K extends keyof SeriesApi, Context = SeriesContext> =
  (context: Context, input: Parameters<SeriesApi[K]>[0]) => ReturnType<SeriesApi[K]>
export declare function installSeries(pool: Pool): Promise<void>
export declare function previewSeries(rule: SeriesRule): SeriesSlot[]
export declare const previewAvailability: Call<'preview', Settings & { storage: Reader }>
export declare const createSeries: Call<'create'>
export declare const getSeries: Call<'get'>
export declare const changeOccurrence: Call<'changeOccurrence'>
export declare const previewCancellation: Call<'previewCancellation'>
export declare const cancelSeries: Call<'cancel'>
export declare const previewSeriesMove: Call<'previewMove'>
export declare const rescheduleSeries: Call<'reschedule'>
export declare function createSeriesHandler(options: {
  basePath?: string
  resolveContext(request: Request, operation: keyof SeriesApi):
    SeriesContext | null | Promise<SeriesContext | null>
}): (request: Request) => Promise<Response>
