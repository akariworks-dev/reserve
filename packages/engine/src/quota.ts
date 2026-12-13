import type { Claim } from './lifecycle.js'

// One active claim, regardless of the number of steps or rooms. Buffers
// reserve resources, but do not prolong the customer's visit.
export function activeVisits(claims: Claim[], now: number, exclude?: string) {
  return claims.filter(
    (c) =>
      c.id !== exclude &&
      (c.status === 'held' || c.status === 'pending' || c.status === 'confirmed') &&
      (c.expiresAt === null || c.expiresAt > now) &&
      c.lines.some((l) => Date.parse(l.endTime) > now),
  ).length
}
