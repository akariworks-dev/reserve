import { operations } from '@reserve/contracts'

export class ReserveApiError extends Error {
  constructor(status, code) {
    super(code)
    this.status = status
    this.code = code
  }
}

export function createReserveClient({ baseURL = '/api', fetch: send = globalThis.fetch } = {}) {
  const api = {}
  for (const { group, name, path } of operations) {
    api[group] ??= {}
    api[group][name] = async (input, signal) => {
      const response = await send(baseURL.replace(/\/+$/, '') + path, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        cache: 'no-store', signal, body: JSON.stringify(input),
      })
      if (!response.ok) {
        const body = await response.json().catch(() => null)
        throw new ReserveApiError(response.status, body?.error ?? 'request_failed')
      }
      return response.json()
    }
  }
  return api
}
