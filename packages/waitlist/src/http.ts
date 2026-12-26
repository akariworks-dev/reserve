import type { OwnerQueue } from './options.js'
import type { WaitlistApi } from '@akariworks/reserve-contracts/waitlist'
import { fields, id, ReservationError } from '@akariworks/reserve-contracts'
import { waitlistOperations } from '@akariworks/reserve-contracts/waitlist'
import { entryChange } from './inputs.js'
import { preference } from './preference.js'

function json(body: unknown, status: number, headers?: Record<string, string>) {
  return Response.json(body, { status, headers: { 'cache-control': 'no-store', ...headers } })
}

export async function respond(request: Pick<Request, 'headers' | 'json'>,
  route: (typeof import('@akariworks/reserve-contracts/waitlist').waitlistOperations)[number],
  resolveOwner: (request: Pick<Request, 'headers' | 'json'>, name: keyof WaitlistApi) => OwnerQueue | null | Promise<OwnerQueue | null>,
  joined = false): Promise<Response> {
  try {
    if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json')
      throw new ReservationError('unsupported_media_type', 415)
    const owner = await resolveOwner(request, route.name)
    if (!owner) throw new ReservationError('unauthorized', 401)
    const input = await Promise.try(() => request.json()).catch(() => { throw new ReservationError('invalid_json', 400) })
    if (route.name === 'get') {
      fields(input, ['entryId'])
      return json(await owner.get(id(input.entryId)), route.success)
    }
    if (route.name === 'join') {
      preference(input)
      id(input.key)
      return json(await owner.join(input), route.success)
    }
    return json(await owner[route.name](entryChange(input)), route.success)
  } catch (error) {
    if (joined) throw error
    if (error instanceof ReservationError) return json({ error: error.code }, error.status)
    return json({ error: 'internal_error' }, 500)
  }
}

export function createWaitlistHandler(options: {
  basePath?: string
  resolveOwner(request: Request, operation: keyof WaitlistApi): OwnerQueue | null | Promise<OwnerQueue | null>
}): (request: Request) => Promise<Response> {
  const { basePath = '/api', resolveOwner } = options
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
