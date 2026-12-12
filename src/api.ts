/** Browser and server transport for third-party adapters. No CMS or UI runtime. */
import type {
  BookingCommand,
  BookingReceipt,
  EmptyReason,
  HoldRequest,
  ResourceAvailability,
  ResourceID,
} from './contracts.js'

import { extractErrorMessage } from './utilities/extractErrorMessage.js'

export type {
  BookingCommand,
  BookingReceipt,
  EmptyReason,
  HoldRequest,
  ResourceAvailability,
  ResourceID,
} from './contracts.js'

export type OfferRequest = {
  date: string
  guestCount?: number
  resource: ResourceID
  resources?: ResourceID[]
  service: ResourceID
}
export type OfferResponse = {
  reason?: EmptyReason
  slots: Array<{ end: string; start: string }>
}
export type BookingRequest = {
  [field: string]: unknown
  idempotencyKey?: string
} & BookingCommand
export type Reservation = {
  [field: string]: unknown
  endTime: string
  id: ResourceID
  startTime: string
  status: string
}
export type CustomerPage = {
  docs: Array<{
    email: string
    firstName?: string
    id: ResourceID
    lastName?: string
    name?: string
    phone?: string
  }>
  hasNextPage: boolean
  totalDocs: number
}

export class ReserveApiError extends Error {
  readonly retryable: boolean
  constructor(
    readonly status: number,
    readonly body: unknown,
  ) {
    const error = body as { error?: unknown; message?: unknown; retryable?: unknown } | null
    const message = error?.error ?? error?.message
    super(
      extractErrorMessage(
        body,
        typeof message === 'string' ? message : `Reservation request failed (${status})`,
      ),
    )
    this.name = 'ReserveApiError'
    this.retryable = error?.retryable === true
  }
}

/** Pass an absolute API base for server-side use. Authentication, request
 * cancellation and retry policy belong to the caller. Writes are never replayed. */
export function createReserveApi({
  baseURL = '/api',
  fetch: send = globalThis.fetch,
}: {
  baseURL?: string
  fetch?: typeof globalThis.fetch
} = {}) {
  const base = baseURL.replace(/\/+$/, '')
  async function request<T>(
    path: string,
    signal?: AbortSignal,
    body?: unknown,
    key?: string,
  ): Promise<T> {
    const response = await send(base + path, {
      cache: 'no-store',
      signal,
      ...(body === undefined
        ? {}
        : {
            body: JSON.stringify(body),
            headers: {
              'Content-Type': 'application/json',
              ...(key !== undefined ? { 'Idempotency-Key': key } : {}),
            },
            method: 'POST',
          }),
    })
    if (!response.ok) {
      throw new ReserveApiError(response.status, await response.json().catch(() => null))
    }
    return response.json() as Promise<T>
  }
  function query(options: Record<string, number | ResourceID[] | string | undefined>) {
    const search = new URLSearchParams()
    for (const [key, value] of Object.entries(options)) {
      if (value !== undefined) {
        search.set(key, Array.isArray(value) ? value.join(',') : String(value))
      }
    }
    return '?' + search.toString()
  }
  return {
    availability: (options: OfferRequest, signal?: AbortSignal) =>
      request<OfferResponse>('/reserve/availability' + query(options), signal),
    book: (input: BookingRequest, signal?: AbortSignal) =>
      request<Reservation>('/reserve/book', signal, input),
    bookOnce: (key: string, input: BookingCommand, signal?: AbortSignal) =>
      request<BookingReceipt>('/reserve/v2/book', signal, input, key),
    cancel: (
      input: { reason?: string; reservationId: ResourceID; token?: string },
      signal?: AbortSignal,
    ) => request<Reservation>('/reserve/cancel', signal, input),
    customers: (
      options: { limit?: number; page?: number; search?: string } = {},
      signal?: AbortSignal,
    ) => request<CustomerPage>('/reservation-customer-search' + query(options), signal),
    effectiveTimezone: (signal?: AbortSignal) =>
      request<{ timeZone: string }>('/reserve/effective-timezone', signal),
    hold: (input: HoldRequest, signal?: AbortSignal) =>
      request<{ expiresAt: string; token: string }>('/reserve/hold', signal, input),
    release: (token: string, signal?: AbortSignal) =>
      request<{ released: number }>('/reserve/hold/release', signal, { token }),
    resourceAvailability: (
      options: { end: string; resource: ResourceID; start: string },
      signal?: AbortSignal,
    ) => request<ResourceAvailability>('/reserve/resource-availability' + query(options), signal),
    slots: (options: OfferRequest, signal?: AbortSignal) =>
      request<{ date: string; guestCount: number } & OfferResponse>(
        '/reserve/slots' + query(options),
        signal,
      ),
  }
}
