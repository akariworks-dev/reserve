import type { DeliveryState, Catalog, Claim, CommandRecord, ReservationEvent, Storage } from '@akariworks/reserve/storage'
export declare function memoryStorage(seed: Catalog & {
  beforeEnqueue?: (event: ReservationEvent) => void | Promise<void>
  onRead?: (name: string) => void
}): Storage & {
  inspect(): { claims: Map<string, Claim>; commands: Map<string, CommandRecord>; events: ReservationEvent[]; deliveries: Map<string, DeliveryState> }
}
/** Runs destructive fixture operations. Supply a fresh isolated scope. */
export declare function verifyStorage(storage: Storage): Promise<void>
