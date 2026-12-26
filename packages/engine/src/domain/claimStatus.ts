import { MAX_EPOCH_MS } from './units.js'
import { indexesCapacity, type ClaimState } from './claim.js'
import type { Busy } from '../types.js'
import { requireThat, type Receipt } from '@akariworks/reserve-contracts'

export function effectiveStatus(claim: Receipt, nowMs: number) {
  return statusAt(claim, nowMs)
}

function statusAt(claim: Pick<Receipt, 'status' | 'expiresAt'>, nowMs: number) {
  requireThat(Number.isSafeInteger(nowMs), 'invalid_clock')
  return (claim.status === 'held' || claim.status === 'pending') &&
    claim.expiresAt !== null &&
    claim.expiresAt <= nowMs
    ? 'expired'
    : claim.status
}

// An allocation can still block a resource after the visit ends (cleanup buffer).
// Callers apply the appropriate end boundary for capacity or owner quotas.
export function occupiesCapacity(claim: ClaimState, now: number) {
  return indexesCapacity(claim) && statusAt(claim, now) !== 'expired'
}

// Recheck storage rows at decision time, including cached or custom readers.
export function activeOccupancy(row: Busy, now: number) {
  requireThat(row && (row.expiresAt == null || Number.isSafeInteger(row.expiresAt)), 'invalid_occupancy', 503)
  if (row.expiresAt != null && row.expiresAt <= now) return false
  requireThat(
    Number.isSafeInteger(row.units) && row.units > 0 &&
      Number.isFinite(row.blockedStart) && Number.isFinite(row.blockedEnd) &&
      row.blockedStart >= -MAX_EPOCH_MS && row.blockedEnd <= MAX_EPOCH_MS &&
      Math.trunc(row.blockedStart) < Math.trunc(row.blockedEnd),
    'invalid_occupancy',
    503,
  )
  return true
}
