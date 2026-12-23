import { requireThat, type NormalizedPlan } from '@akariworks/reserve-contracts'

export type PlannedLine = {
  service: string
  resource: string
  startTime: string
  endTime: string
  guestCount: number
  blockedStart: number
  blockedEnd: number
  stepId?: string
  role?: string
  required?: boolean
}
export type Allocation = PlannedLine & { units: number }

// Expiration is observed at decision time. It is never a stored transition.
export type ClaimState =
  | { status: 'held'; expiresAt: number }
  | { status: 'pending'; expiresAt: number | null }
  | { status: 'confirmed' | 'cancelled' | 'released'; expiresAt: null }

export type Claim = ClaimState & {
  id: string
  revision: number
  actor: string
  lines: Allocation[]
  plan?: NormalizedPlan
  bindings?: { key: string; stepId: string }[]
}

export function assertClaimState(state: { status: string; expiresAt: number | null }): asserts state is ClaimState {
  const { status, expiresAt } = state
  const valid = expiresAt === null
    ? status === 'pending' || status === 'confirmed' || status === 'cancelled' || status === 'released'
    : (status === 'held' || status === 'pending') && Number.isSafeInteger(expiresAt)
  requireThat(valid, 'invalid_claim_state', 503)
}

// Keep even expired rows until the next write. Readers filter by their own
// decision instant and indexed adapters need the old row count on replacement.
export function indexesCapacity(state: ClaimState): boolean {
  assertClaimState(state)
  return state.status !== 'cancelled' && state.status !== 'released'
}
