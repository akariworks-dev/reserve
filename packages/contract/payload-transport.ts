import assert from 'node:assert/strict'
import { initTransaction, killTransaction, type Endpoint, type Payload } from 'payload'
import { localRequest } from '../payload/request.js'

// Each SDK call gets its own body reader, including calls awaiting authorization.
export function payloadTransport(payload: Payload, endpoints: Endpoint[], user: unknown, rollback = false) {
  const fetch: typeof globalThis.fetch = async (url, init = {}) => {
    const endpoint = endpoints.find(route => '/api' + route.path === url)
    assert(endpoint)
    assert.equal(endpoint.method, init.method?.toLowerCase())
    const body = init.body
    assert(typeof body === 'string')
    const req = Object.assign(await localRequest(payload), {
      user, headers: new Headers(init.headers), json: async () => JSON.parse(body),
    })
    if (rollback) assert(await initTransaction(req))
    try {
      const response = await endpoint.handler(req)
      if (rollback) assert(response.ok, 'Joined routes must throw failures to the host')
      assert.equal(response.headers.get('cache-control'), 'no-store')
      return response
    } finally {
      if (rollback) await killTransaction(req)
    }
  }
  return { fetch }
}
