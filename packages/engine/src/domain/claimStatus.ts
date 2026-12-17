import { requireThat, type Receipt } from '@akariworks/reserve-contracts'

export function effectiveStatus(claim: Receipt, nowMs: number) {
  requireThat(Number.isSafeInteger(nowMs), 'invalid_clock')
  return (claim.status === 'held' || claim.status === 'pending') &&
    claim.expiresAt !== null &&
    claim.expiresAt <= nowMs
    ? 'expired'
    : claim.status
}

// An allocation can still block a resource after the visit ends (cleanup buffer).
// Callers apply the appropriate end boundary for capacity or owner quotas.
export function occupiesCapacity(claim: Receipt, now: number) {
  const status = effectiveStatus(claim, now)
  return status === 'held' || status === 'pending' || status === 'confirmed'
}
