import type { SeriesApi } from '@akariworks/reserve-contracts/series'
export type * from '@akariworks/reserve-contracts/series'
export { ReserveApiError } from './index.js'
export type SeriesClient = {
  [K in keyof SeriesApi]: (input: Parameters<SeriesApi[K]>[0], signal?: AbortSignal) => ReturnType<SeriesApi[K]>
}
export declare function createSeriesClient(options?: { baseURL?: string; fetch?: typeof fetch }): SeriesClient
