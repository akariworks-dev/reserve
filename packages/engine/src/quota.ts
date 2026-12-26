import { occupiesCapacity } from './domain/claimStatus.js'
import type { OwnerActivity, Reader } from './types.js'

export function ownerActivity(reader: Reader, actor: string, now: number): Promise<OwnerActivity[]> {
  return reader.ownerActivity?.(actor, now) ?? reader.ownerClaims(actor, now)
}

// One active claim, regardless of the number of steps or rooms. Buffers
// reserve resources, but do not prolong the customer's visit.
export function activeVisit(claim: OwnerActivity, now: number) {
  return occupiesCapacity(claim, now) && claim.lines.some(line => Date.parse(line.endTime) > now)
}

type OwnerLimitCheck = {
  now: number
  limit: number
  incoming: number
  exclude?: string
}

export function exceedsOwnerLimit(
  claims: readonly OwnerActivity[],
  { now, limit, incoming, exclude }: OwnerLimitCheck,
) {
  let total = incoming
  if (total > limit) return true
  for (const claim of claims) {
    if (claim.id === exclude || !activeVisit(claim, now)) continue
    total++
    if (total > limit) return true
  }
  return false
}
