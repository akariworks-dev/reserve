export { checkAvailability, getAvailableSlots } from '../adapters/payload/availability.js'
export type { EmptyReason } from '../adapters/payload/availability.js'
// Public compatibility facade. Database access lives in the Payload adapter.
export { buildOverlapQuery, loadOccupancy } from '../adapters/payload/occupancy.js'
export type { LoadedOccupancy } from '../adapters/payload/occupancy.js'
export { peakUnits } from '../domain/capacity.js'
export type { Occupancy } from '../domain/capacity.js'
export { isBlockingStatus, validateTransition } from '../domain/status.js'
export { computeEndTime } from '../domain/time.js'
