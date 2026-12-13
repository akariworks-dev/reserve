import { observeOperation, type OperationDetails } from './observability.js'
export type { QueryWork } from './queryWork.js'
export type { ReserveObservation, ReserveObserver } from './observability.js'
export { createReserveMetrics } from './metrics.js'
import { constraints } from './constraints.js'
import { configurationFields, setting } from './configuration.js'
export { ConfigurationError } from './configuration.js'
import { compileDelivery } from './events.js'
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
export type { CatalogIssue } from './catalogCheck.js'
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
    allowOffGrid = false,
    allowExpiredReschedule = false,
    transitionPolicies = [],
    principal = actor,
    providers = [],
    externalBusy,
    newId = () => globalThis.crypto.randomUUID(),
    ...localRules
  }: EngineOptions,
  offering?: Offering,
  outbox?: Options['outbox'],
  extensions?: Omit<ReturnType<typeof configure>, 'consumers'>,
): Engine {
  const { settings, calendars } = extensions ?? constraints(localRules, [])
  validateTimezone(timezone)
  const rules = registry(policies, transitionPolicies, extensions?.defaults)
  requireThat(externalBusy === undefined, 'use_calendar_snapshots')
  const options: Options = {
    ...settings,
    offering,
    outbox,
    allowDurationOverride,
    allowOffGrid: allowOffGrid === true,
    allowExpiredReschedule: allowExpiredReschedule === true,
    ...rules,
    requiredCalendars: calendars,
    actor: id(actor),
    clock,
    timezone,
    newId,
    principal: id(principal),
    providers: calendarFacts(providers),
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
  const { storage, ...options } = config
  return createReserveFactory(options)(storage)
}

// Request-bound adapters compile the registry once and inject a fresh transaction per request.
export function createReserveFactory(config: Omit<ReserveOptions, 'storage'>) {
  configurationFields(config, '', [
    'clock',
    'newId',
    'observe',
    'rules',
    'definitions',
    'delivery',
    'outbox',
    'plugins',
    'policies',
    'transitionPolicies',
  ])
  const { clock, newId, observe } = config
  for (const [key, fn] of Object.entries({ clock, newId, observe })) {
    setting(fn === undefined || typeof fn === 'function', key)
  }
  const { consumers, ...extensions } = configure(config)
  const bindDelivery = compileDelivery(consumers, { clock, observe, delivery: config.delivery })
  const targets = outboxTargets(config.outbox)
  const { select, catalog } = definitions(config.definitions)
  return (storage: ReserveOptions['storage']): Reserve => {
    requireThat(typeof storage === 'function', 'invalid_storage_factory')
    return {
      ...recovery(storage, clock),
      inspectOutbox: ({ scope, consumer }) => inspectOutbox(storage(id(scope)), consumer, clock),
      ...bindDelivery?.(storage),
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
        return createAdmin(storage(id(scope)), {
          clock,
          offerings: catalog,
          maxFlexibleDuration: extensions.settings.maxFlexibleDuration,
        })
      },
    }
  }
}
