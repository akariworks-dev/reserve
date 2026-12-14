import type { PayloadRequest } from 'payload'
import type { SeriesApi } from '@akariworks/reserve-contracts/series'
import type { Principal, reservationPlugin } from './index.js'

type SeriesPrincipal = Omit<Principal, 'owner' | 'grants'>
export declare function reservationSeriesPlugin(options: Parameters<typeof reservationPlugin>[0] & {
  authorizeSeries(req: PayloadRequest, operation: keyof SeriesApi, input: unknown):
    SeriesPrincipal | null | Promise<SeriesPrincipal | null>
}): ReturnType<typeof reservationPlugin>
