import { requireThat, type NormalizedPlan, type Receipt } from '@akariworks/reserve-contracts'
import type { BookingPolicy, Transition } from './extensions.js'
export type { Transition } from './extensions.js'
import { HoldCutoffFailure, runPolicy } from './domain/bookingPolicies.js'
import type { Allocation } from './plan.js'

export type Claim = Receipt & {
  actor: string
  lines: Allocation[]
  plan?: NormalizedPlan
  bindings?: { key: string; stepId: string }[]
}
export type ProposedState = Pick<Claim, 'status' | 'expiresAt' | 'lines'>
type Action = Transition | 'create' | 'hold'
type Settings = {
  allowExpiredReschedule: boolean
  cancellationNoticeMinutes: number
  rescheduleNoticeMinutes: number
  rescheduleStatus: 'preserve' | 'pending'
  pendingUntil: 'start' | 'end'
  holdMs: number
  pendingMs?: number
  policies: readonly BookingPolicy[]
}

export function effectiveStatus(claim: Receipt, nowMs: number) {
  requireThat(Number.isSafeInteger(nowMs), 'invalid_clock')
  return (claim.status === 'held' || claim.status === 'pending') &&
    claim.expiresAt !== null &&
    claim.expiresAt <= nowMs
    ? 'expired'
    : claim.status
}

export function requireTransition(
  claim: Claim,
  action: Transition,
  now: number,
  options: Settings,
) {
  const held = action === 'release' || action === 'convert'
  const allowed = held
    ? claim.status === 'held'
    : claim.status === 'pending' || (claim.status === 'confirmed' && action !== 'confirm')
  requireThat(allowed, 'invalid_transition', 409)
  if (action === 'convert')
    requireThat(claim.expiresAt !== null && claim.expiresAt > now, 'hold_mismatch', 409)
  if (effectiveStatus(claim, now) === 'expired') {
    requireThat(
      action !== 'confirm' && (action !== 'reschedule' || options.allowExpiredReschedule),
      'pending_expired',
      409,
    )
  }
  const notice =
    action === 'cancel'
      ? options.cancellationNoticeMinutes
      : action === 'reschedule'
        ? options.rescheduleNoticeMinutes
        : 0
  if (notice) {
    requireThat(
      claim.lines.every((line) => Date.parse(line.startTime) - now >= notice * 60000),
      'notice_required',
      409,
    )
  }
}

function holdExpiry(lines: Allocation[], now: number, options: Settings) {
  const first = Math.min(...lines.map((line) => Date.parse(line.startTime)))
  let expiry = Math.min(now + options.holdMs, first + (options.pendingUntil === 'start' ? 0 : 1))
  for (const { code, holdUntil } of options.policies) {
    if (!holdUntil) continue
    const until = runPolicy(
      code,
      () => holdUntil(first),
      (value) => Number.isSafeInteger(value) && value > now,
      HoldCutoffFailure,
    )
    expiry = Math.min(expiry, until)
  }
  return expiry
}

function pendingExpiry(
  old: Claim | undefined,
  lines: Allocation[],
  now: number,
  options: Settings,
) {
  const start =
    options.pendingUntil === 'start'
      ? Math.min(...lines.map((line) => Date.parse(line.startTime)))
      : null
  if (options.pendingMs === undefined) return start

  // Moving an active pending booking must not renew its confirmation window.
  // An explicitly permitted move after expiry starts a fresh window.
  const previous =
    old?.status === 'pending' && old.expiresAt !== null && old.expiresAt > now
      ? old.expiresAt
      : Infinity
  const expiry = Math.min(now + options.pendingMs, previous, start ?? Infinity)
  requireThat(Number.isSafeInteger(expiry), 'invalid_clock')
  return expiry
}

export function nextState(
  action: Action,
  old: Claim | undefined,
  lines: Allocation[],
  now: number,
  options: Settings,
): ProposedState {
  const status =
    action === 'hold'
      ? 'held'
      : action === 'cancel'
        ? 'cancelled'
        : action === 'release'
          ? 'released'
          : action === 'confirm'
            ? 'confirmed'
            : action === 'reschedule' && options.rescheduleStatus === 'preserve'
              ? old!.status
              : 'pending'
  const expiresAt =
    status === 'held'
      ? holdExpiry(lines, now, options)
      : status === 'pending'
        ? pendingExpiry(old, lines, now, options)
        : null
  requireThat(expiresAt === null || expiresAt > now, 'pending_expired', 409)
  return { status, expiresAt, lines }
}
