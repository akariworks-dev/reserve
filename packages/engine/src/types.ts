import type {
  Constraints,
  PolicySet,
  RuleSet,
  ReservationEvent,
  ReservePlugin,
} from './extensions.js'
export type { EventConsumer, ReservationEvent, ReservePlugin } from './extensions.js'
import type { ReserveObserver } from './observability.js'
import type { Service } from './plan.js'
import type { Engine, Receipt } from '@akariworks/reserve-contracts'
import type { Claim } from './lifecycle.js'
import type { ClaimState } from './domain/claim.js'
import type { Schedule } from './domain/schedule.js'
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
export type OwnerActivity = ClaimState & { id: string; lines: { endTime: string }[] }

export interface Reader {
  /** All potentially active visits, rechecked against the final decision time. */
  ownerClaims(actor: string, now: number): Promise<Claim[]>
  /** Same scope and candidates as ownerClaims. Include all unbuffered line ends. */
  ownerActivity?(actor: string, now: number): Promise<OwnerActivity[]>
  claim(id: string): Promise<Claim | undefined>
  services(ids: string[]): Promise<Map<string, Service>>
  resources(ids: string[]): Promise<Map<string, Resource>>
  busy(ids: string[], from: number, to: number, now: number, exclude?: string): Promise<Busy[]>
}
export type LockedCatalog = {
  resources: Map<string, Resource>
  services: Map<string, Service>
}

export interface CommandJournal {
  /** Serialize even before a receipt exists. A serial transaction queue may use a no-op. */
  lockCommand(principal: string, key: string): Promise<void>
  command(principal: string, key: string): Promise<CommandRecord | undefined>
  record(principal: string, key: string, row: CommandRecord): Promise<void>
}

// Every method operates on the same scoped session until the callback settles.
export interface BookingWriter extends Reader, CommandJournal {
  lockKey(kind: 'owner' | 'outbox', key: string): Promise<void>
  /** Lock resources before services. Optionally return all requested rows from the
   * locking statements. Returning void makes the engine read them under lock. */
  lock(resources: string[], services: string[]): Promise<LockedCatalog | void>
  save(claim: Claim): Promise<void>
  enqueue(event: ReservationEvent): Promise<void>
  /** Persist the receipt under event.principal and key together with the event.
   * Omit on wrappers intercepting record or enqueue separately. */
  recordAndEnqueue?(key: string, row: CommandRecord, event: ReservationEvent): Promise<void>
  /** Optional bulk append. Lock in input order, then read heads from a fresh
   * snapshot and build one row per queue. Keep all locks until transaction end. */
  appendDeliveries?(
    claimId: string,
    queues: readonly { consumer: string; lockKey: string }[],
    build: (consumer: string, head?: DeliveryJob) => { key: string; body: Extract<DeliveryState, { status: 'queued' }> },
  ): Promise<void>
  /** Earliest outstanding revision for this consumer and claim, including blocked jobs. */
  queueHead(consumer: string, claimId: string): Promise<DeliveryJob | undefined>
  setDelivery(key: string, state: Extract<DeliveryState, { status: 'queued' }>): Promise<void>
}

export interface Transaction extends BookingWriter {
  lock(resources: string[], services: string[], editing?: boolean): Promise<LockedCatalog | void>
  setDelivery(key: string, state: DeliveryState): Promise<void>
  /** Serialize first use within a scope and namespace, until transaction end. */
  lockKey(kind: 'owner' | 'delivery' | 'outbox', key: string): Promise<void>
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
  insertCatalog<K extends keyof Catalog>(kind: K, row: Catalog[K][number]): Promise<void>
  updateCatalog<K extends keyof Catalog>(kind: K, row: Catalog[K][number]): Promise<void>
  replaceSchedules(id: string, schedules: Schedule[], revision: number): Promise<number>
}
export type CreationLine = Pick<Busy, 'resource' | 'blockedStart' | 'blockedEnd'> & { service: string }

export type CreationLock = (lines: readonly CreationLine[]) => Promise<LockedCatalog | void>

export type CreationWriter = BookingWriter & {
  lockCreation?: CreationLock
  /** Read after the command lock. Services only determine the initial lock set. */
  readCreation?(principal: string, key: string, ids: string[]): Promise<{
    command?: CommandRecord
    services?: LockedCatalog['services']
  }>
  /** Atomically insert a new claim, its allocations, the command receipt and event.
   * Omit on decorators that intercept any of those writes. */
  insertAndRecord?(claim: Claim, key: string, row: CommandRecord, event: ReservationEvent): Promise<void>
}

export interface BookingStorage extends Reader {
  /** Optional dedicated checkout for one new booking or hold with fixed resources.
   * Never expose it on a joined session or share its writer with another command. */
  singleCreate?(work: (tx: CreationWriter) => Promise<Receipt>): Promise<Receipt>
  readonly joined?: boolean
  /** Atomically save the claim, occupancy, receipt, event and configured jobs. */
  transaction<T>(work: (tx: BookingWriter) => Promise<T>): Promise<T>
}

export interface Storage extends BookingStorage {
  transaction<T>(work: (tx: Transaction) => Promise<T>): Promise<T>
}
export type Settings = {
  slotStepMinutes?: number
  holdMs?: number
  /** Optional confirmation timeout in milliseconds, independent of the hold duration. */
  pendingMs?: number
  pendingUntil?: 'start' | 'end'
  rescheduleStatus?: 'preserve' | 'pending'
  maxFlexibleDuration?: number
}

export type EngineOptions = RuleSet & {
  settings?: Settings
  /** Best effort, after an engine operation or durable delivery attempt settles. */
  observe?: ReserveObserver
  allowOffGrid?: boolean
  allowExpiredReschedule?: boolean
  storage: BookingStorage
  actor: string
  externalBusy?: never
  timezone?: string
  newId?: () => string
  clock?: () => number
  providers?: readonly CalendarSnapshot[]
  principal?: string
  allowDurationOverride?: boolean
}
export type CalendarSnapshot = {
  code: string
  version: string
  asOf: number
  maxAgeMs: number
  coverage?: 'complete' | { from: number; to: number }
  intervals: readonly Pick<Busy, 'resource' | 'blockedStart' | 'blockedEnd'>[]
}
export type RequestContext = Pick<EngineOptions, 'timezone' | 'providers' | 'policies'> & {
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
type CompiledSettings = Settings & Constraints
type OptionalSettings = 'slotStepMinutes' | 'pendingMs' | 'maxActivePerOwner'
export type Options = Required<Omit<EngineOptions, 'storage' | 'externalBusy' | 'observe' | 'settings' | keyof RuleSet>> &
  Required<Omit<CompiledSettings, OptionalSettings>> &
  Pick<CompiledSettings, OptionalSettings> & {
    policies: Required<PolicySet>
    outbox?: { scope: string; targets: readonly string[] }
    offering?: Offering
    definition?: CompiledDefinition
  }
export type ReserveOptions = RuleSet & Pick<EngineOptions, 'observe' | 'clock' | 'newId' | 'settings'> & {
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
  storage(scope: string): Storage
}
export interface ReserveOutbox {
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
}

export interface Reserve {
  /** Server-side delivery operations. Only installed consumers can poll or dispatch. */
  readonly outbox: ReserveOutbox
  /** Server-only historical migration using the compiled clock, cutoff and owner quota. */
  importClaims(input: {
    scope: string
    grants: { importClaims: true }
    claims: HistoricalClaim[]
    dryRun?: boolean
  }): ReturnType<typeof import('./import.js').importClaims>
  forRequest(context: RequestContext): Engine
  forAdmin(context: { scope: string; grants: { manageCatalog: true } }): Admin
}
