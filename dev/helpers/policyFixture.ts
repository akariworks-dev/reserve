import type { BookingPolicy } from '../../src/domain/bookingPolicies.js'

/** Only installed in the Vitest host. Individual tests can change the decision
 * between a hold and its conversion without rebuilding Payload. */
export const policyFixture: { allows: BookingPolicy['allows'] } = { allows: () => true }
