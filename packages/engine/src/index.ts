import { observeOperation, type OperationDetails } from './observability.js'
export type { QueryWork } from './queryWork.js'
export type { ReserveObservation, ReserveObserver } from './observability.js'
export { createReserveMetrics } from './metrics.js'
import { createDeliveryWorker } from './events.js'
export { PermanentDeliveryError } from './retry.js'
import { inspectOutbox, outboxTargets, recovery } from './outbox.js'
import { definitions, type Offering } from './definitions.js'
export type { BookingDefinition } from './definitions.js'
import { findPlans } from './planner.js'
import type { EngineOptions, ReserveOptions, Reserve, Options } from './types.js'
import type { Engine } from '@reserve/contracts'
import type { Action, CommandInput } from './commands.js'
import { validateTimezone } from './utilities/timezoneUtils.js'
import { execute, previewReschedule, getBooking } from './commands.js'
import { id, requireThat } from './rules.js'
import { check, evaluate, search } from './search.js'
import { operations } from '@reserve/contracts'
import { calendarFacts } from './facts.js'
import { createAdmin } from './admin.js'
export type { TransitionRule } from './transitions.js'
export type { Constraints, CalendarRequirement } from './constraints.js'
export { ownerQuota, cancellationWindow, rescheduleWindow, requireCalendar } from './constraints.js'
import { configure, registry } from './plugins.js'

export type {
  DeliveryState,
  DeliveryJob,
  DeadLetter,
  DrainOptions,
  OutboxReport,
  OutboxHealth,
  OutboxStats,
  Resource,
  Catalog,
  Busy,
  HistoricalClaim,
  CommandRecord,
  ReservationEvent,
  Reader,
  Transaction,
  Storage,
  EngineOptions,
  CalendarSnapshot,
  Rules,
  RequestContext,
  EventConsumer,
  ReservePlugin,
  ReserveOptions,
  Reserve,
} from './types.js'
export type { BookingPolicy } from './policies.js'
export type { Service, Allocation } from './plan.js'
export type { CapacityConflict } from './impact.js'
export type { Claim, TransitionPolicy } from './lifecycle.js'
export type { Schedule } from './utilities/scheduleUtils.js'

export { createEventDispatcher } from './events.js'
export { validateCatalog, validateSchedules } from './catalog.js'
export { importClaims } from './import.js'
export { capacityConflicts } from './impact.js'
export { effectiveStatus } from './lifecycle.js'
export * from '@reserve/contracts'

export function createReservationEngine(input: EngineOptions): Engine {
  return engine(input)
}
function engine(
  {
    storage,
    observe,
    actor,
    timezone = 'UTC',
    policies = [],
    clock = Date.now,
    allowDurationOverride = false,
    pendingUntil = 'end',
    rescheduleStatus = 'preserve',
    slotStepMinutes,
    allowOffGrid = false,
    allowExpiredReschedule = false,
    transitionPolicies = [],
    principal = actor,
    providers = [],
    externalBusy,
    cancellationNoticeMinutes = 0,
    rescheduleNoticeMinutes = 0,
    newId = () => globalThis.crypto.randomUUID(),
    holdMs = 300000,
    maxFlexibleDuration = 1440,
    maxActivePerOwner,
  }: EngineOptions,
  offering?: Offering,
  outbox?: Options['outbox'],
  extensions?: Pick<ReturnType<typeof configure>, 'calendars' | 'defaults'>,
): Engine {
  requireThat(
    maxActivePerOwner === undefined ||
      (Number.isSafeInteger(maxActivePerOwner) && maxActivePerOwner > 0),
    'invalid_owner_limit',
  )
  validateTimezone(timezone)
  requireThat(
    slotStepMinutes === undefined ||
      (Number.isSafeInteger(slotStepMinutes) && slotStepMinutes > 0 && slotStepMinutes <= 1440),
    'invalid_slot_step',
  )
  const rules = registry(policies, transitionPolicies, extensions?.defaults)
  requireThat(
    ['start', 'end'].includes(pendingUntil) && ['preserve', 'pending'].includes(rescheduleStatus),
  )
  requireThat(externalBusy === undefined, 'use_calendar_snapshots')
  requireThat(Number.isSafeInteger(cancellationNoticeMinutes) && cancellationNoticeMinutes >= 0)
  requireThat(Number.isSafeInteger(rescheduleNoticeMinutes) && rescheduleNoticeMinutes >= 0)
  requireThat(
    Number.isSafeInteger(holdMs) &&
      holdMs > 0 &&
      Number.isSafeInteger(maxFlexibleDuration) &&
      maxFlexibleDuration > 0 &&
      maxFlexibleDuration <= 1440,
  )
  const options: Options = {
    offering,
    outbox,
    maxActivePerOwner,
    allowDurationOverride,
    pendingUntil,
    rescheduleStatus,
    slotStepMinutes,
    allowOffGrid: allowOffGrid === true,
    allowExpiredReschedule: allowExpiredReschedule === true,
    ...rules,
    requiredCalendars: extensions?.calendars ?? [],
    actor: id(actor),
    clock,
    timezone,
    newId,
    principal: id(principal),
    providers: calendarFacts(providers),
    holdMs,
    maxFlexibleDuration,
    cancellationNoticeMinutes,
    rescheduleNoticeMinutes,
  }
  const command = (name: Action) => (input: CommandInput, details?: OperationDetails) =>
    execute(storage, options, name, input, details)
  const handlers: Engine = {
    availability: {
      findPlans: (input, details?: OperationDetails) => findPlans(storage, options, input, details),
      search: (input, details?: OperationDetails) => search(storage, options, input, details),
      check: (input, details?: OperationDetails) => check(storage, options, input, details),
      evaluate: (input, details?: OperationDetails) => evaluate(storage, options, input, details),
    },
    bookings: {
      get: (input) => getBooking(storage, options, input),
      previewReschedule: (input) => previewReschedule(storage, options, input),
      create: command('create'),
      reschedule: command('reschedule'),
      confirm: command('confirm'),
      cancel: command('cancel'),
    },
    holds: { create: command('hold'), release: command('release'), convert: command('convert') },
  }
  const diagnostics = [...rules.policies, ...rules.transitionPolicies]
  for (const { group, name, operation, validate } of operations) {
    const methods = handlers[group as keyof Engine] as Record<
      string,
      (input: never, details?: OperationDetails) => Promise<unknown>
    >
    const handle = methods[name]
    if (!handle) throw new Error('Missing handler for ' + group + '.' + name)
    const run = async (input: never, details?: OperationDetails) => {
      validate(input)
      return handle(input, details)
    }
    methods[name] = observe
      ? observeOperation(observe, operation, storage.joined === true, diagnostics, run)
      : (input) => run(input)
  }
  return handlers
}

export function createReserve(config: ReserveOptions): Reserve {
  return createReserveFactory(config)(config.storage)
}

// Request-bound adapters compile the registry once and inject a fresh transaction per request.
export function createReserveFactory(config: Omit<ReserveOptions, 'storage'>) {
  const { clock, newId, observe } = config
  const { consumers, settings, ...extensions } = configure(config)
  const delivery = { ...config.delivery }
  const targets = outboxTargets(config.outbox)
  const select = definitions(config.definitions)
  return (storage: ReserveOptions['storage']): Reserve => {
    requireThat(typeof storage === 'function', 'invalid_storage_factory')
    return {
      ...recovery(storage, clock),
      inspectOutbox: ({ scope, consumer }) => inspectOutbox(storage(id(scope)), consumer, clock),
      ...(consumers.length
        ? createDeliveryWorker(consumers, { storage, clock, delivery, observe })
        : {}),
      forRequest({
        scope,
        principal,
        owner = principal,
        offering,
        grants = {},
        timezone,
        providers,
        externalBusy,
        policies = [],
        transitionPolicies = [],
      }) {
        requireThat(externalBusy === undefined, 'use_calendar_snapshots')
        id(principal)
        id(owner)
        requireThat(principal === owner || grants.actForOwner === true, 'forbidden', 403)
        return engine(
          {
            ...settings,
            storage: storage(id(scope)),
            actor: owner,
            principal,
            clock,
            newId,
            observe,
            timezone,
            providers,
            policies,
            transitionPolicies,
            allowDurationOverride: grants.allowDurationOverride === true,
            allowOffGrid: grants.allowOffGrid === true,
            allowExpiredReschedule: grants.allowExpiredReschedule === true,
          },
          select(offering),
          targets && { scope, targets },
          extensions,
        )
      },
      forAdmin({ scope, grants }) {
        requireThat(grants?.manageCatalog === true, 'forbidden', 403)
        return createAdmin(storage(id(scope)), { clock })
      },
    }
  }
}
