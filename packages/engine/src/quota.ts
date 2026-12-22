import { occupiesCapacity } from './domain/claimStatus.js'
import type { Claim } from './lifecycle.js'

// One active claim, regardless of the number of steps or rooms. Buffers
// reserve resources, but do not prolong the customer's visit.
export function activeVisit(claim: Claim, now: number) {
  return occupiesCapacity(claim, now) && claim.lines.some(line => Date.parse(line.endTime) > now)
}

export function activeVisits(claims: Claim[], now: number, exclude?: string) {
  let total = 0
  for (const claim of claims) {
    if (claim.id !== exclude && activeVisit(claim, now)) total++
  }
  return total
}
