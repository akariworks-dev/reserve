export class ReserveApiError extends Error {
  constructor(status, code) {
    super(code)
    this.status = status
    this.code = code
  }
}

export function createReserveClient({ baseURL = '/api', fetch: send = globalThis.fetch } = {}) {
  const operation = route => async (input, signal) => {
    const response = await send(baseURL.replace(/\/+$/, '') + '/reserve/' + route, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      cache: 'no-store', signal, body: JSON.stringify(input),
    })
    if (!response.ok) {
      const body = await response.json().catch(() => null)
      throw new ReserveApiError(response.status, body?.error ?? 'request_failed')
    }
    return response.json()
  }
  return {
    availability: { search: operation('availability/search'), check: operation('availability/check') },
    bookings: {
      previewReschedule: operation('bookings/previewReschedule'),
      create: operation('bookings/create'), confirm: operation('bookings/confirm'),
      cancel: operation('bookings/cancel'), reschedule: operation('bookings/reschedule'),
    },
    holds: {
      create: operation('holds/create'), release: operation('holds/release'), convert: operation('holds/convert'),
    },
  }
}
