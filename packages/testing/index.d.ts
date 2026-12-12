import type { Catalog, Claim, CommandRecord, ReservationEvent, Storage } from '@reserve/engine'
export declare function memoryStorage(seed: Catalog & {
  beforeEnqueue?: (event: ReservationEvent) => void | Promise<void>
  onRead?: (name: string) => void
}): Storage & {
  inspect(): { claims: Map<string, Claim>; commands: Map<string, CommandRecord>; events: ReservationEvent[] }
}
