import type { SeriesContext } from './index.js'
import type { SeriesApi } from '@akariworks/reserve-contracts/series'
import { ReservationError } from '@akariworks/reserve-contracts'
import { seriesOperations } from '@akariworks/reserve-contracts/series'
import { SeriesRuleError } from './recurrence-preview.js'
import { executeSeries } from './adapter.js'
import { postgresContext } from './recurrence-postgres.js'

function json(body: unknown, status: number, headers?: Record<string, string>) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } })
}

export function createSeriesHandler(options: {
  basePath?: string
  resolveContext(request: Request, operation: keyof SeriesApi):
    SeriesContext | null | Promise<SeriesContext | null>
}): (request: Request) => Promise<Response> {
  const { basePath = '/api', resolveContext } = options
  if (typeof resolveContext !== 'function') throw new TypeError('Expected resolveContext')
  const root = basePath.replace(/\/+$/, '')
  const routes = new Map(seriesOperations.map(route => [root + route.path, route]))
  return async request => {
    const route = routes.get(new URL(request.url).pathname)
    if (!route) return json({ error: 'not_found' }, 404)
    if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, { Allow: 'POST' })
    if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json')
      return json({ error: 'unsupported_media_type' }, 415)
    try {
      const context = await resolveContext(request, route.name)
      if (!context) return json({ error: 'unauthorized' }, 401)
      const input = await Promise.try(() => request.json()).catch(() => { throw new ReservationError('invalid_json', 400) })
      route.validate(input)
      return json(await executeSeries(postgresContext(context), route.name, input), route.success)
    } catch (error) {
      if (error instanceof SeriesRuleError) error = error.toReservationError()
      if (error instanceof ReservationError) {
        const body: { error: string; occurrence?: number } = { error: error.code }
        if ('occurrence' in error && typeof error.occurrence === 'number' && Number.isInteger(error.occurrence))
          body.occurrence = error.occurrence
        return json(body, error.status)
      }
      return json({ error: 'internal_error' }, 500)
    }
  }
}
