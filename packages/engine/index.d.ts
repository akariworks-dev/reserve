import type { BookingPolicy } from './dist/policies.js'
import type { Service } from './dist/plan.js'
import type { PlanInput, Stage } from './dist/input.js'
import type { Claim, Receipt, MovePreview, TransitionPolicy } from './dist/lifecycle.js'
import type { Schedule } from './dist/utilities/scheduleUtils.js'
export type { BookingPolicy } from './dist/policies.js'
export type { Service, Allocation } from './dist/plan.js'
export type { BookingIntent, BookingStep, StepResource, PlanInput, Stage } from './dist/input.js'
export { capacityConflicts, type CapacityConflict } from './dist/impact.js'
export { ReservationError } from './dist/input.js'
export { effectiveStatus, type Claim, type Receipt, type MovePreview, type TransitionPolicy } from './dist/lifecycle.js'
export { bookingWindow } from './dist/domain/bookingPolicies.js'
export type { Schedule } from './dist/utilities/scheduleUtils.js'

export interface Resource {
  catalogRevision?: number
  id: string
  quantity: number
  capacityMode: 'per-guest' | 'per-reservation'
  role?: string
  scheduleMode?: 'optional' | 'required' | 'capacity-only'
  serviceAccess?: 'all' | 'selected' | 'none'
  scheduleRevision?: number
  schedules: Schedule[]
  active?: boolean
  services?: string[]
}
export interface Catalog { services: Service[]; resources: Resource[] }
export interface Busy {
  resource: string
  blockedStart: number
  blockedEnd: number
  units: number
}
export type HistoricalClaim = Pick<Claim, 'id' | 'actor'> & {
  lines: (Required<Omit<Stage, 'durationMinutes'>> & Busy)[]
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
export type Create = { key: string } & PlanInput
export type MoveInput = { id: string; revision: number } & (
  (PlanInput & { startTime?: never }) | { startTime: string; steps?: never; stages?: never }
)
export type Convert = Change & (PlanInput | { stages?: never; steps?: never })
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
    previewReschedule(input: MoveInput): Promise<MovePreview>
    reschedule(input: MoveInput & { key: string }): Promise<Receipt>
  }
  holds: {
    create(input: Create): Promise<Receipt>
    convert(input: Convert): Promise<Receipt>
    release(input: Change): Promise<Receipt>
  }
}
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
  rescheduleNoticeMinutes?: number
  holdMs?: number
  allowDurationOverride?: boolean
  pendingUntil?: 'start' | 'end'
  rescheduleStatus?: 'preserve' | 'pending'
  maxFlexibleDuration?: number
}
export declare function createReservationEngine(options: EngineOptions): Engine
