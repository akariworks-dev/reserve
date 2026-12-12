/** Browser and server transport for third-party adapters. No CMS or UI runtime. */
import type {
  BookingCommand,
  BookingReceipt,
  EmptyReason,
  HoldRequest,
  ResourceAvailability,
  ResourceID,
} from './contracts.js'

import { readCapabilities } from './sdk/capabilities.js'
import { extractErrorMessage } from './utilities/extractErrorMessage.js'

export { RESERVE_API_VERSION } from './contracts.js'
export type {
  BookingCommand,
  BookingReceipt,
  EmptyReason,
  HoldRequest,
  ReservationStage,
  ReserveCapabilities,
  ResourceAvailability,
  ResourceID,
} from './contracts.js'
export { planRental, planSeries, planStay } from './domain/bookingModels.js'
export { ReserveProtocolError } from './sdk/capabilities.js'

export {
  createOfferSource,
  type OfferReader,
  type OfferSnapshot,
  type OfferSource,
} from './sdk/offerSource.js'

export type OfferRequest = {
  date: string
  guestCount?: number
  resource: ResourceID
  resources?: ResourceID[]
  service: ResourceID
}
export type OfferSlot = { end: string; start: string }
export type OfferResponse = {
  reason?: EmptyReason
  slots: OfferSlot[]
}
export type BookingRequest = {
  [field: string]: unknown
  idempotencyKey?: string
} & BookingCommand
export type Reservation = {
  [field: string]: unknown
  endTime: string
  id: ResourceID
  revision?: number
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
  readonly code?: string
  readonly policy?: string
  readonly retryable: boolean
  constructor(
    readonly status: number,
    readonly body: unknown,
  ) {
    const error = body as {
      error?: unknown
      message?: unknown
      policy?: unknown
      retryable?: unknown
    } | null
    const message = error?.error ?? error?.message
    super(
      extractErrorMessage(
        body,
        typeof message === 'string' ? message : `Reservation request failed (${status})`,
      ),
    )
    this.name = 'ReserveApiError'
    if (typeof error?.error === 'string' && /^[a-z][a-z0-9_]*$/.test(error.error)) {
      this.code = error.error
    }
    if (typeof error?.policy === 'string') {
      this.policy = error.policy
    }
    this.retryable = error?.retryable === true
  }
}

export type ReserveApiOptions = {
  baseURL?: string
  fetch?: typeof globalThis.fetch
  reservationsSlug?: string
}
export type ReserveApi = ReturnType<typeof createReserveApi>
export type HoldReceipt = { expiresAt: string; token: string }

/** Pass an absolute API base for server-side use. Authentication, request
 * cancellation and retry policy belong to the caller. Writes are never replayed. */
export function createReserveApi({
  baseURL = '/api',
  fetch: send = globalThis.fetch,
  reservationsSlug = 'reservations',
}: ReserveApiOptions = {}) {
  const base = baseURL.replace(/\/+$/, '')
  async function request<T>(
    path: string,
    signal?: AbortSignal,
    body?: unknown,
    options: { key?: string; method?: 'PATCH' | 'POST'; revision?: number } = {},
  ): Promise<T> {
    const { key, revision } = options
    const response = await send(base + path, {
      cache: 'no-store',
      signal,
      ...(body === undefined
        ? {}
        : {
            body: JSON.stringify(body),
            headers: {
              'Content-Type': 'application/json',
              ...(revision !== undefined ? { 'If-Match': '"' + String(revision) + '"' } : {}),
              ...(key !== undefined ? { 'Idempotency-Key': key } : {}),
            },
            method: options.method ?? 'POST',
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
      request<BookingReceipt>('/reserve/v2/book', signal, input, { key }),
    cancel: (
      {
        revision,
        ...input
      }: { reason?: string; reservationId: ResourceID; revision?: number; token?: string },
      signal?: AbortSignal,
    ) => request<Reservation>('/reserve/cancel', signal, input, { revision }),
    capabilities: async (signal?: AbortSignal) =>
      readCapabilities(await request<unknown>('/reserve/capabilities', signal)),
    customers: (
      options: { limit?: number; page?: number; search?: string } = {},
      signal?: AbortSignal,
    ) => request<CustomerPage>('/reservation-customer-search' + query(options), signal),
    effectiveTimezone: (signal?: AbortSignal) =>
      request<{ timeZone: string }>('/reserve/effective-timezone', signal),
    hold: (input: HoldRequest, signal?: AbortSignal) =>
      request<HoldReceipt>('/reserve/hold', signal, input),
    /** Claim in order. Never try another resource after an ambiguous failure. */
    holdFirstAvailable: async (
      resources: readonly ResourceID[],
      input: Omit<HoldRequest, 'items' | 'resource'>,
      signal?: AbortSignal,
    ) => {
      const seen = new Set<string>()
      for (const resource of resources) {
        if (seen.has(String(resource))) {
          continue
        }
        seen.add(String(resource))
        const plan = { ...input, resource }
        try {
          const hold = await request<HoldReceipt>('/reserve/hold', signal, plan)
          return { ...hold, plan }
        } catch (error) {
          if (
            !(error instanceof ReserveApiError) ||
            error.status !== 409 ||
            error.retryable ||
            ![
              'outside_schedule',
              'resource_inactive',
              'service_not_offered',
              'slot_taken',
            ].includes(error.code ?? '')
          ) {
            throw error
          }
        }
      }
      return null
    },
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
    update: async (
      id: ResourceID,
      revision: number,
      patch: Record<string, unknown>,
      signal?: AbortSignal,
    ) =>
      (
        await request<{ doc: Reservation }>(
          '/' + encodeURIComponent(reservationsSlug) + '/' + encodeURIComponent(String(id)),
          signal,
          patch,
          { method: 'PATCH', revision },
        )
      ).doc,
  }
}
