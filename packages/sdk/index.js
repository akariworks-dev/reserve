import { mapOperations } from '@akariworks/reserve-contracts'

export class ReserveApiError extends Error {
  constructor(status, code) {
    super(code)
    this.status = status
    this.code = code
  }
}

export function createReserveClient({ baseURL = '/api', fetch: send = globalThis.fetch } = {}) {
  const root = baseURL.replace(/\/+$/, '')
  return mapOperations(({ path }) => async (input, signal) => {
    const response = await send(root + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      cache: 'no-store', signal, body: JSON.stringify(input),
    })
    if (!response.ok) {
      const body = await response.json().catch(() => null)
      const code = typeof body?.error === 'string' ? body.error : 'request_failed'
      throw new ReserveApiError(response.status, code)
    }
    return response.json()
  })
}
