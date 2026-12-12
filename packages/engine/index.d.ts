import type { BookingPolicy } from './dist/domain/bookingPolicies.js'
import type { Schedule } from './dist/utilities/scheduleUtils.js'
export { bookingWindow, type BookingPolicy } from './dist/domain/bookingPolicies.js'
export type { Schedule } from './dist/utilities/scheduleUtils.js'

export interface Service {
  id: string
  duration: number
  durationType: 'fixed' | 'flexible' | 'full-day'
  requiredResources: string[]
  active?: boolean
  bufferTimeBefore?: number
  bufferTimeAfter?: number
}
export interface Resource {
  id: string
  quantity: number
  capacityMode: 'per-guest' | 'per-reservation'
  scheduleRevision?: number
  schedules: Schedule[]
  active?: boolean
  services?: string[]
}
export interface Catalog { services: Service[]; resources: Resource[] }
export interface Stage {
  service: string
  resource: string
  startTime: string
  endTime?: string
  guestCount?: number
}
export interface Busy {
  resource: string
  blockedStart: number
  blockedEnd: number
  units: number
}
export type Allocation = Required<Stage> & Busy
export type Receipt = {
  id: string
  revision: number
  status: 'pending' | 'confirmed' | 'cancelled' | 'held' | 'released'
  expiresAt: number | null
}
export type Claim = Receipt & { actor: string; lines: Allocation[] }
export type CommandRecord = { intent: string; receipt: Receipt }
export type ReservationEvent = Receipt & { eventId: string; action: string; occurredAt: number }
export interface Reader {
  services(ids: string[]): Promise<Map<string, Service>>
  resources(ids: string[]): Promise<Map<string, Resource>>
  busy(ids: string[], from: number, to: number, now: number, exclude?: string): Promise<Busy[]>
}
export interface Transaction extends Reader {
  claim(id: string): Promise<Claim | undefined>
  command(actor: string, key: string): Promise<CommandRecord | undefined>
  lock(resources: string[], services: string[]): Promise<void>
  save(claim: Claim): Promise<void>
  record(actor: string, key: string, row: CommandRecord): Promise<void>
  enqueue(event: ReservationEvent): Promise<void>
}
export interface Storage extends Reader {
  transaction<T>(work: (tx: Transaction) => Promise<T>): Promise<T>
}
export interface Search {
  serviceId: string
  resources: { anyOf: string[]; allOf?: never } | { allOf: string[]; anyOf?: never }
  range: { from: string; to: string }
  projection?: 'days' | 'first' | 'slots' | 'resources'
  guestCount?: number
}
export type Offer = { date: string; startTime: string; endTime: string; resources: string[] }
export type Create = { key: string; stages: Stage[] }
export type Change = { id: string; revision: number; key: string }
export interface Engine {
  availability: {
    search<T extends Search>(input: T): Promise<Array<T extends { projection: 'days' }
      ? { date: string } : 'days' extends T['projection'] ? Offer | { date: string } : Offer>>
  }
  bookings: {
    create(input: Create): Promise<Receipt>
    confirm(input: Change): Promise<Receipt>
    cancel(input: Change): Promise<Receipt>
    reschedule(input: Change & Create): Promise<Receipt>
  }
  holds: {
    create(input: Create): Promise<Receipt>
    convert(input: Change & Create): Promise<Receipt>
    release(input: Change): Promise<Receipt>
  }
}
export type EngineOptions = {
  storage: Storage
  actor: string
  timezone?: string
  policies?: readonly BookingPolicy[]
  newId?: () => string
  clock?: () => number
  externalBusy?: (query: { ids: string[]; from: number; to: number; now: number; signal: AbortSignal }) =>
    Promise<Omit<Busy, 'units'>[]>
  calendarTimeoutMs?: number
  cancellationNoticeMinutes?: number
  holdMs?: number
  maxFlexibleDuration?: number
}
export declare class ReservationError extends Error {
  code: string
  status: number
  constructor(code: string, status?: number)
}
export declare function createReservationEngine(options: EngineOptions): Engine
