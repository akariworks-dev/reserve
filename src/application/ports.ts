import type { BookingReceipt, ResourceID } from '../contracts.js'
import type { Occupancy } from '../domain/capacity.js'
import type { CapacityMode } from '../domain/model.js'
import type { Schedule } from '../utilities/scheduleUtils.js'
import type { ReservationEvent } from './dispatchReservationEvents.js'

export type Row = Record<string, unknown>
export type CatalogRepository = {
  resources: (ids: ResourceID[]) => Promise<Map<string, Row>>
  schedules: (ids: ResourceID[]) => Promise<Map<string, Schedule[]>>
}
export type LoadedOccupancy = {
  capacityMode: CapacityMode
  occupancies: Occupancy[]
  peak?: (start: Date, end: Date) => number
  quantity: number
  sources: { external: number; fetched: number; holds: number; sibling: number }
}
export type OccupancyReader = (
  ids: ResourceID[],
  start: Date,
  end: Date,
  resources?: Map<string, Row>,
) => Promise<Map<string, LoadedOccupancy>>

export type ReservationRepository = {
  create: () => Promise<BookingReceipt>
}
/** Owns both the unique claim and the receipt in the booking transaction. */
export type CommandStore = {
  execute: (
    key: string,
    digest: string,
    book: ReservationRepository['create'],
  ) => Promise<BookingReceipt>
  read: (key: string) => Promise<{ intentDigest: string; receipt: BookingReceipt | null } | null>
}
export type TransactionManager = <T>(attempt: () => Promise<T>) => Promise<T>
export type EventStore = {
  claim: (
    id: ResourceID,
    lease: string,
    leaseMs: number,
  ) => Promise<{ attempts: number; event: ReservationEvent } | null>
  due: (limit: number) => Promise<ResourceID[]>
  settle: (
    id: ResourceID,
    lease: string,
    state: 'dead' | 'delivered' | 'pending',
    delay: number,
  ) => Promise<unknown>
}
