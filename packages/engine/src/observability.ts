import type { QueryWork } from './queryWork.js'
import { ReservationError, type Operation } from '@akariworks/reserve-contracts'
import { HoldCutoffFailure, PolicyFailure } from './domain/bookingPolicies.js'

// Only engine-defined labels leave this boundary. In particular a custom adapter
// can throw a ReservationError with arbitrary text in its code or cause.
const conflicts = [
  'slot_taken',
  'owner_limit',
  'stale_revision',
  'key_reused',
  'catalog_changed',
  'flexible_duration_conflict',
  'definition_changed',
  'hold_mismatch',
  'pending_expired',
  'invalid_transition',
] as const
const denials = [
  'policy_denied',
  'transition_denied',
  'notice_required',
  'outside_schedule',
  'off_grid',
  'past',
  'service_unavailable',
  'resource_unavailable',
  'definition_mismatch',
  'definition_unavailable',
  'forbidden',
  'not_found',
] as const
type Reason =
  | (typeof conflicts)[number]
  | (typeof denials)[number]
  | 'invalid_input'
  | 'calendar_unavailable'
  | 'policy_failure'
  | 'unavailable'
  | 'internal_error'
  | 'rejected'

type Rejection = {
  outcome: 'conflict' | 'denied' | 'invalid' | 'error'
  reason: Reason
  policy?: string
}
type Decision = { outcome: 'success' | 'replay'; reason?: never; policy?: never } | Rejection
type DeliveryOutcome = 'delivered' | 'skipped' | 'deferred' | 'lease_lost' | 'failed'

export type ReserveObservation = Readonly<
  | (Decision & {
      kind: 'operation'
      operation: Operation
      joined: boolean
      durationMs: number
      query?: QueryWork
    })
  | { kind: 'delivery'; outcome: DeliveryOutcome; durationMs: number }
>
export type ReserveObserver = (event: ReserveObservation) => void

// One instance per call. Never attach these fields to a public response or receipt.
export type OperationDetails = {
  query?: QueryWork
  replayed?: boolean
  reason?: string
  policy?: string
}

function emit(observe: ReserveObserver, event: ReserveObservation) {
  try {
    // No waiting for exporters. An async sink may still reject after the request returns.
    const result: unknown = observe(Object.freeze(event))
    if (result !== undefined) void Promise.resolve(result).catch(() => {})
  } catch {
    // A diagnostic failure cannot change a successful result or mask a rejection.
  }
}

function rejection(code: string, status?: number): Rejection {
  if (status !== undefined && status >= 500) {
    return { outcome: 'error', reason: code === 'calendar_unavailable' ? code : 'unavailable' }
  }
  const conflict = conflicts.find((reason) => reason === code)
  if (conflict) return { outcome: 'conflict', reason: conflict }
  const denial = denials.find((reason) => reason === code)
  if (denial) return { outcome: 'denied', reason: denial }
  if (status === 400 || status === 413) return { outcome: 'invalid', reason: 'invalid_input' }
  return { outcome: 'denied', reason: 'rejected' }
}

// Even reading the properties of a third-party exception can throw.
function safely<T>(read: () => T, fallback: T): T {
  try {
    return read()
  } catch {
    return fallback
  }
}

function failure(error: unknown, policies: readonly { code?: string }[]): Rejection {
  if (error instanceof PolicyFailure || error instanceof HoldCutoffFailure) {
    return { outcome: 'error', reason: 'policy_failure', policy: error.policy }
  }
  if (!(error instanceof ReservationError)) return { outcome: 'error', reason: 'internal_error' }
  const result = rejection(error.code, error.status)
  if (result.reason === 'policy_denied' || result.reason === 'transition_denied') {
    const policy = (error.cause as { policy?: unknown } | undefined)?.policy
    const match = policies.find((p) => p.code === policy)
    if (match?.code) result.policy = match.code
  }
  return result
}

type Handler<I, R> = (input: I, details?: OperationDetails) => Promise<R>

export function observeOperation<I, R>(
  observe: ReserveObserver,
  operation: Operation,
  joined: boolean,
  policies: readonly { code?: string }[],
  run: Handler<I, R>,
): Handler<I, R> {
  return async (input) => {
    const start = performance.now()
    const details: OperationDetails = {}
    const report = (result: Decision) =>
      emit(observe, {
        kind: 'operation',
        operation,
        joined,
        ...result,
        ...(details.query && {
          query: Object.freeze(
            result.outcome !== 'success' && details.query.stop === 'complete'
              ? { ...details.query, stop: 'error' as const }
              : details.query,
          ),
        }),
        durationMs: performance.now() - start,
      })
    let result: R
    try {
      result = await run(input, details)
    } catch (error) {
      report(safely(() => failure(error, policies), { outcome: 'error', reason: 'internal_error' }))
      throw error
    }
    if (details.reason) {
      const denied = rejection(details.reason)
      if (details.policy) denied.policy = details.policy
      report(denied)
    } else {
      report({ outcome: details.replayed ? 'replay' : 'success' })
    }
    return result
  }
}

export function observeDelivery<Args extends unknown[]>(
  observe: ReserveObserver | undefined,
  attempt: (...args: Args) => Promise<boolean>,
) {
  if (!observe) return attempt
  return async (...args: Args) => {
    const start = performance.now()
    let outcome: DeliveryOutcome = 'failed'
    try {
      const delivered = await attempt(...args)
      outcome = delivered ? 'delivered' : 'skipped'
      return delivered
    } catch (error) {
      const code = safely(() => (error instanceof ReservationError ? error.code : ''), '')
      if (code === 'delivery_lease_lost') outcome = 'lease_lost'
      if (['prior_delivery_pending', 'delivery_in_progress', 'retry_later'].includes(code))
        outcome = 'deferred'
      throw error
    } finally {
      emit(observe, { kind: 'delivery', outcome, durationMs: performance.now() - start })
    }
  }
}
