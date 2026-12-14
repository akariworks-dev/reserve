import { snapshotReader } from './postgres-batch.js'
import { ReservationError } from '@akariworks/reserve-contracts'
import { seriesOperations } from '@akariworks/reserve-contracts/series'
import { withPostgresTransaction } from '@akariworks/reserve-postgres'
import { SeriesRuleError } from './recurrence-preview.js'
import { previewAvailability } from './recurrence-availability.js'
import {
  createSeries, getSeries, changeOccurrence, previewCancellation,
  cancelSeries, previewSeriesMove, rescheduleSeries,
} from './recurrence-postgres.js'

const handlers = {
  preview(ctx, input) {
    return withPostgresTransaction(ctx.pool, async ({ client, storage }) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY')
      return previewAvailability({ ...ctx, storage: snapshotReader(storage(ctx.scope)) }, input)
    })
  },
  create: createSeries, get: getSeries, changeOccurrence, previewCancellation,
  cancel: cancelSeries, previewMove: previewSeriesMove, reschedule: rescheduleSeries,
}

function json(body, status, headers) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } })
}

export function createSeriesHandler({ basePath = '/api', resolveContext }) {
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
      let input
      try {
        input = await request.json()
      } catch {
        return json({ error: 'invalid_json' }, 400)
      }
      route.validate(input)
      return json(await handlers[route.name](context, input), route.success)
    } catch (error) {
      if (error instanceof SeriesRuleError) return json({ error: 'invalid_rule' }, 400)
      if (error instanceof ReservationError) {
        const body = { error: error.code }
        if (Number.isInteger(error.occurrence)) body.occurrence = error.occurrence
        return json(body, error.status)
      }
      return json({ error: 'internal_error' }, 500)
    }
  }
}
