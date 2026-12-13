import type { BookingPolicy } from './dist/domain/bookingPolicies.js'
import type { Schedule } from './dist/utilities/scheduleUtils.js'
export { bookingWindow, type BookingPolicy } from './dist/domain/bookingPolicies.js'
export type { Schedule } from './dist/utilities/scheduleUtils.js'

export interface Service {
  catalogRevision?: number
  id: string
  duration: number
  durationOverride?: { min: number; max: number }
  durationType: 'fixed' | 'flexible' | 'full-day'
  requiredResources: string[]
  active?: boolean
  bufferTimeBefore?: number
  bufferTimeAfter?: number
}
export interface Resource {
  catalogRevision?: number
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
  durationMinutes?: number
  guestCount?: number
}
export interface Busy {
  resource: string
  blockedStart: number
  blockedEnd: number
  units: number
}
export type Allocation = Required<Omit<Stage, 'durationMinutes'>> & Busy
export type Receipt = {
  id: string
  revision: number
  status: 'pending' | 'confirmed' | 'cancelled' | 'held' | 'released'
  expiresAt: number | null
}
export type Claim = Receipt & { actor: string; lines: Allocation[] }
export type HistoricalClaim = Pick<Claim, 'id' | 'actor' | 'lines'> & {
  status: 'pending' | 'confirmed' | 'cancelled'
}
export declare function validateSchedules(schedules: Schedule[]): void
export declare function validateCatalog(input: Catalog): void
export declare function importClaims(storage: Storage, input: {
  claims: HistoricalClaim[]
  pendingUntil: 'start' | 'end'
  dryRun?: boolean
  clock?: () => number
}): Promise<{ dryRun: boolean; planned: number; inserted: number; unchanged: number }>
export type CommandRecord = { intent: string; receipt: Receipt }
export type ReservationEvent = Receipt & { eventId: string; action: string; occurredAt: number }
export interface Reader {
  claim(id: string): Promise<Claim | undefined>
  services(ids: string[]): Promise<Map<string, Service>>
  resources(ids: string[]): Promise<Map<string, Resource>>
  busy(ids: string[], from: number, to: number, now: number, exclude?: string): Promise<Busy[]>
}
export interface Transaction extends Reader {
  /** Required for concurrent writers unless transactions already serialize commands. */
  lockCommand?(actor: string, key: string): Promise<void>
  command(actor: string, key: string): Promise<CommandRecord | undefined>
  lock(resources: string[], services: string[]): Promise<void>
  save(claim: Claim): Promise<void>
  record(actor: string, key: string, row: CommandRecord): Promise<void>
  enqueue(event: ReservationEvent): Promise<void>
}
export interface Storage extends Reader {
  transaction<T>(work: (tx: Transaction) => Promise<T>): Promise<T>
}
interface RequestOptions {
  serviceId: string
  guestCount?: number
  durationMinutes?: number
  excludeReservationId?: string
}
export type Check = RequestOptions & { resourceIds: string[]; startTime: string; endTime?: string }
export type CheckResult = { available: true; startTime: string; endTime: string } |
  { available: false; reason: string }
type Selection = { anyOf: string[]; allOf?: never } | { allOf: string[]; anyOf?: never }
export type Search = RequestOptions & {
  range: { from: string; to: string }
  notBefore?: string
  projection?: 'days' | 'first' | 'slots' | 'resources' | 'summary'
} & ({ resources: Selection; alternatives?: never } |
     { alternatives: Array<{ id: string; resources: string[] }>; resources?: never })
export type Offer = { date: string; startTime: string; endTime: string; resources: string[]; alternativeId?: string }
export type DaySummary = { date: string; slotCount: number; firstAvailableAt: string | null }
type Row<P> = P extends 'days' ? { date: string } : P extends 'summary' ? DaySummary : Offer
export type SearchResult<T extends Search> = Array<'projection' extends keyof T ? Row<T['projection']> : Offer>
export type Create = { key: string; stages: Stage[] }
export type Change = { id: string; revision: number; key: string }
export interface Engine {
  availability: {
    search<T extends Search>(input: T): Promise<SearchResult<T>>
    check(input: Check): Promise<CheckResult>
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
export type TransitionPolicy = (input: {
  action: 'confirm' | 'cancel' | 'release' | 'reschedule' | 'convert'
  nowMs: number
  claim: Readonly<Claim>
}) => boolean
export type EngineOptions = {
  transitionPolicies?: readonly TransitionPolicy[]
  slotStepMinutes?: number
  allowOffGrid?: boolean
  allowExpiredReschedule?: boolean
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
  allowDurationOverride?: boolean
  pendingUntil?: 'start' | 'end'
  rescheduleStatus?: 'preserve' | 'pending'
  maxFlexibleDuration?: number
}
export declare class ReservationError extends Error {
  code: string
  status: number
  constructor(code: string, status?: number)
}
export declare function createReservationEngine(options: EngineOptions): Engine
