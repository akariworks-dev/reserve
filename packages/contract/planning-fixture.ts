import type { FindPlans } from '@akariworks/reserve-contracts'
import { catalog, query } from './fixtures.ts'

export const range = { from: query.range.from, to: '2032-02-04' }
export const parallel = {
  range, limit: 100,
  steps: [
    { id: 'one', serviceId: 'visit', resources: { allOf: ['staff0'] } },
    { id: 'two', serviceId: 'visit', resources: { allOf: ['staff1'] }, parallelWith: 'one' },
  ],
} satisfies FindPlans

export function sharedPool(count: number) {
  const seed = catalog()
  seed.resources[2].quantity = 3
  const rows = Array.from({ length: count }, (_, i) => {
    const blockedStart = Date.parse(range.from) + i * 15 * 60000
    return { resource: 'pool', blockedStart, blockedEnd: blockedStart + 10 * 60000, units: 1 }
  })
  return { seed, rows }
}
