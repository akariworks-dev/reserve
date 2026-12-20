import { fields, id, ReservationError } from '@akariworks/reserve-contracts'
import { waitlistOperations } from '@akariworks/reserve-contracts/waitlist'

/** @param {unknown} body @param {number} status @param {Record<string, string>} [headers] */
function json(body, status, headers) {
  return Response.json(body, { status, headers: { 'cache-control': 'no-store', ...headers } })
}

/** @type {typeof import('./adapter.js').respond} */
export async function respond(request, route, resolveOwner, joined = false) {
  try {
    if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json')
      throw new ReservationError('unsupported_media_type', 415)
    const owner = await resolveOwner(request, route.name)
    if (!owner) throw new ReservationError('unauthorized', 401)
    const input = await request.json().catch(() => { throw new ReservationError('invalid_json', 400) })
    if (route.name === 'get') {
      fields(input, ['entryId'])
      return json(await owner.get(id(input.entryId)), route.success)
    }
    return json(await owner[route.name](input), route.success)
  } catch (error) {
    if (joined) throw error
    if (error instanceof ReservationError) return json({ error: error.code }, error.status)
    return json({ error: 'internal_error' }, 500)
  }
}

/** @type {typeof import('./index.js').createWaitlistHandler} */
export function createWaitlistHandler({ basePath = '/api', resolveOwner }) {
  if (typeof resolveOwner !== 'function') throw new TypeError('Expected resolveOwner')
  const root = basePath.replace(/\/+$/, '')
  const routes = new Map(waitlistOperations.map(route => [root + route.path, route]))
  return async request => {
    const route = routes.get(new URL(request.url).pathname)
    if (!route) return json({ error: 'not_found' }, 404)
    if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, { Allow: 'POST' })
    return respond(request, route, (_, name) => resolveOwner(request, name))
  }
}
