import type { CompiledTransition } from './transitions.js'
import type {
  BookingPolicy,
  CalendarRequirement,
  ReservationEvent,
  ReservePlugin,
  TransitionPolicy,
  TransitionRule,
} from './extensions.js'
export type { EventConsumer, ReservationEvent, ReservePlugin } from './extensions.js'
import type { ReserveObserver } from './observability.js'
import type { Service } from './plan.js'
import type { Engine, Receipt } from '@akariworks/reserve-contracts'
import type { Claim } from './lifecycle.js'
import type { Schedule } from './utilities/scheduleUtils.js'
import type { BookingDefinition, CompiledDefinition, Offering } from './definitions.js'
import type { Admin } from './admin.js'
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
export interface Catalog {
  services: Service[]
  resources: Resource[]
}
export interface Busy {
  resource: string
  blockedStart: number
  blockedEnd: number
  expiresAt?: number | null
  units: number
}
export type HistoricalClaim = Pick<Claim, 'id' | 'actor'> & {
  lines: ({
    stepId?: string
    service: string
    resource: string
    startTime: string
    endTime: string
    guestCount: number
  } & Busy)[]
  status: 'pending' | 'confirmed' | 'cancelled'
}
export type CommandRecord = { intent: string; receipt: Receipt }
export type DeadLetter = {
  eventId: string
  consumer: string
  token: string
  reason: 'permanent' | 'exhausted'
  failures: number
  firstFailedAt: number
  stoppedAt: number
}
export type DeliveryJob = {
  failures?: number
  firstFailedAt?: number
  dead?: DeadLetter
  claimId: string
  eventId: string
  revision: number
  consumer: string
  /** Only the first outstanding revision of a claim/consumer pair is schedulable. */
  dueAt: number | null
}
export type OutboxReport = {
  delivered: number
  skipped: number
  failures: { eventId: string; consumer: string; error: unknown }[]
}
export type OutboxStats = {
  pending: number
  blocked: number
  due: number
  leased: number
  /** Includes failed deliveries whose retry deadline has already passed. */
  retrying: number
  dead: number
  firstFailedAt: number | null
  earliestDueAt: number | null
}
export type OutboxHealth = Omit<OutboxStats, 'earliestDueAt' | 'firstFailedAt'> & {
  oldestDueMs: number
  oldestFailureMs: number
}
export type DrainOptions = { scope: string; limit?: number; signal?: AbortSignal }
export type DeliveryState =
  | { status: 'dead'; job: DeliveryJob & { dead: DeadLetter } }
  | { status: 'queued'; job: DeliveryJob }
  | { status: 'delivered'; deliveredAt: number }
  | { status: 'leased'; token: string; until: number; job?: DeliveryJob }
  | { status: 'retry'; after: number; job?: DeliveryJob }
export interface Reader {
  /** All potentially active visits, rechecked against the final decision time. */
  ownerClaims(actor: string, now: number): Promise<Claim[]>
  claim(id: string): Promise<Claim | undefined>
  services(ids: string[]): Promise<Map<string, Service>>
  resources(ids: string[]): Promise<Map<string, Resource>>
  busy(ids: string[], from: number, to: number, now: number, exclude?: string): Promise<Busy[]>
}
export type LockedCatalog = {
  resources: Map<string, Resource>
  services: Map<string, Service>
}

export interface Transaction extends Reader {
  /** Serialize first use within a scope and namespace, until transaction end. */
  lockKey(kind: 'owner' | 'delivery' | 'outbox', key: string): Promise<void>
  /** Optional bulk append. Lock in input order, then read heads from a fresh
   * snapshot and build one row per queue. Keep all locks until transaction end. */
  appendDeliveries?(
    claimId: string,
    queues: readonly { consumer: string; lockKey: string }[],
    build: (consumer: string, head?: DeliveryJob) => { key: string; body: DeliveryState },
  ): Promise<void>
  /** Earliest outstanding revision for this consumer and claim, including blocked jobs. */
  queueHead(consumer: string, claimId: string): Promise<DeliveryJob | undefined>
  /** Return at most limit jobs ordered by dueAt, ignoring null deadlines and other consumers. */
  dueDeliveries(consumers: string[], now: number, limit: number): Promise<DeliveryJob[]>
  deadLetters(consumer: string, limit: number): Promise<DeadLetter[]>
  /** Aggregate unfinished queued jobs for a single consumer in one snapshot. */
  outboxStats(consumer: string, now: number): Promise<OutboxStats>
  event(eventId: string): Promise<ReservationEvent | undefined>
  delivery(key: string): Promise<DeliveryState | undefined>
  /** Optional poll read after the delivery lock. Return the same scoped rows
   * as delivery(key) and event(eventId) from a fresh snapshot. */
  deliveryWithEvent?(key: string, eventId: string): Promise<{
    state: DeliveryState | undefined
    event: ReservationEvent | undefined
  }>
  setDelivery(key: string, state: DeliveryState): Promise<void>
  /** Serialize even before a receipt exists. A serial transaction queue may use a no-op. */
  lockCommand(principal: string, key: string): Promise<void>
  command(principal: string, key: string): Promise<CommandRecord | undefined>
  /** Lock resources before services. Optionally return all requested rows from the
   * locking statements. Returning void makes the engine read them under lock. */
  lock(resources: string[], services: string[], editing?: boolean): Promise<LockedCatalog | void>
  insertCatalog<K extends keyof Catalog>(kind: K, row: Catalog[K][number]): Promise<void>
  updateCatalog<K extends keyof Catalog>(kind: K, row: Catalog[K][number]): Promise<void>
  replaceSchedules(id: string, schedules: Schedule[], revision: number): Promise<number>
  save(claim: Claim): Promise<void>
  record(principal: string, key: string, row: CommandRecord): Promise<void>
  enqueue(event: ReservationEvent): Promise<void>
}
export interface Storage extends Reader {
  readonly joined?: boolean
  transaction<T>(work: (tx: Transaction) => Promise<T>): Promise<T>
}
export type EngineOptions = {
  /** Best effort, after an engine operation or durable delivery attempt settles. */
  observe?: ReserveObserver
  transitionPolicies?: readonly (TransitionPolicy | TransitionRule)[]
  maxActivePerOwner?: number
  slotStepMinutes?: number
  allowOffGrid?: boolean
  allowExpiredReschedule?: boolean
  storage: Storage
  actor: string
  externalBusy?: never
  timezone?: string
  policies?: readonly BookingPolicy[]
  newId?: () => string
  clock?: () => number
  providers?: readonly CalendarSnapshot[]
  principal?: string
  cancellationNoticeMinutes?: number
  rescheduleNoticeMinutes?: number
  holdMs?: number
  /** Optional confirmation timeout in milliseconds, independent of the hold duration. */
  pendingMs?: number
  allowDurationOverride?: boolean
  pendingUntil?: 'start' | 'end'
  rescheduleStatus?: 'preserve' | 'pending'
  maxFlexibleDuration?: number
}
export type CalendarSnapshot = {
  code: string
  version: string
  asOf: number
  maxAgeMs: number
  coverage?: 'complete' | { from: number; to: number }
  intervals: readonly Pick<Busy, 'resource' | 'blockedStart' | 'blockedEnd'>[]
}
export type Rules = Pick<
  EngineOptions,
  | 'maxActivePerOwner'
  | 'slotStepMinutes'
  | 'holdMs'
  | 'pendingMs'
  | 'maxFlexibleDuration'
  | 'cancellationNoticeMinutes'
  | 'rescheduleNoticeMinutes'
  | 'pendingUntil'
  | 'rescheduleStatus'
>
export type RequestContext = Pick<
  EngineOptions,
  'timezone' | 'providers' | 'policies' | 'transitionPolicies'
> & {
  scope: string
  principal: string
  externalBusy?: never
  owner?: string
  offering?: string
  grants?: Pick<
    EngineOptions,
    'allowDurationOverride' | 'allowExpiredReschedule' | 'allowOffGrid'
  > & { actForOwner?: boolean }
}
export type Options = Required<
  Omit<
    EngineOptions,
    | 'transitionPolicies'
    | 'observe'
    | 'externalBusy'
    | 'storage'
    | 'slotStepMinutes'
    | 'pendingMs'
    | 'maxActivePerOwner'
  >
> &
  Pick<EngineOptions, 'slotStepMinutes' | 'pendingMs' | 'maxActivePerOwner'> & {
    transitionPolicies: readonly CompiledTransition[]
    requiredCalendars: readonly CalendarRequirement[]
    outbox?: { scope: string; targets: readonly string[] }
    offering?: Offering
    definition?: CompiledDefinition
  }
export type ReserveOptions = Pick<
  EngineOptions,
  'observe' | 'clock' | 'newId' | 'policies' | 'transitionPolicies'
> & {
  definitions?: readonly BookingDefinition[]
  /** Explicit consumer names for new writes. No targets means manual dispatch only. */
  outbox?: readonly string[]
  delivery?: {
    leaseMs?: number
    retryMs?: number
    maxRetryMs?: number
    maxAttempts?: number
    jitter?: number
  }
  plugins?: readonly ReservePlugin[]
  rules?: Rules
  storage(scope: string): Storage
}
export interface Reserve {
  /** Oldest stopped deliveries for one consumer. Requires independent storage. */
  listDeadLetters(input: { scope: string; consumer: string; limit?: number }): Promise<DeadLetter[]>
  /** Reset one stopped delivery. A token can only be used once. */
  resumeDelivery(input: {
    scope: string
    consumer: string
    eventId: string
    token: string
  }): Promise<void>
  /** Server-only queue health. Requires independent storage, no delivery handlers. */
  inspectOutbox(input: { scope: string; consumer: string }): Promise<OutboxHealth>
  /** Poll a single batch of committed, eligible delivery jobs. No background timer. */
  drainOutbox?: (input: DrainOptions) => Promise<OutboxReport>
  dispatch?: (input: {
    scope: string
    event: ReservationEvent
    signal?: AbortSignal
  }) => Promise<void>
  forRequest(context: RequestContext): Engine
  forAdmin(context: { scope: string; grants: { manageCatalog: true } }): Admin
}
