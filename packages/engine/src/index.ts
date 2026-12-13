import { findPlans } from './planner.js'
import type { EngineOptions, ReserveOptions, Reserve, Options } from './types.js'
import type { Engine } from '@reserve/contracts'
import type { Action, CommandInput } from './commands.js'
import { preparePolicies } from './domain/bookingPolicies.js'
import { validateTimezone } from './utilities/timezoneUtils.js'
import { execute, previewReschedule, getBooking } from './commands.js'
import { id, requireThat } from './rules.js'
import { check, evaluate, search } from './search.js'
import { operations } from '@reserve/contracts'
import { calendarFacts } from './facts.js'
import { createAdmin } from './admin.js'
import { configure } from './plugins.js'

export type {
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

export function createReservationEngine({
  storage,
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
}: EngineOptions): Engine {
  validateTimezone(timezone)
  requireThat(
    slotStepMinutes === undefined ||
      (Number.isSafeInteger(slotStepMinutes) && slotStepMinutes > 0 && slotStepMinutes <= 1440),
    'invalid_slot_step',
  )
  requireThat(
    Array.isArray(transitionPolicies) && transitionPolicies.every((p) => typeof p === 'function'),
    'invalid_transition_policy',
  )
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
    allowDurationOverride,
    pendingUntil,
    rescheduleStatus,
    slotStepMinutes,
    allowOffGrid: allowOffGrid === true,
    allowExpiredReschedule: allowExpiredReschedule === true,
    transitionPolicies: [...transitionPolicies],
    actor: id(actor),
    clock,
    timezone,
    policies: preparePolicies(policies),
    newId,
    principal: id(principal),
    providers: calendarFacts(providers),
    holdMs,
    maxFlexibleDuration,
    cancellationNoticeMinutes,
    rescheduleNoticeMinutes,
  }
  const command = (name: Action) => (input: CommandInput) => execute(storage, options, name, input)
  const handlers: Engine = {
    availability: {
      findPlans: (input) => findPlans(storage, options, input),
      search: (input) => search(storage, options, input),
      check: (input) => check(storage, options, input),
      evaluate: (input) => evaluate(storage, options, input),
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
  for (const { group, name, validate } of operations) {
    const methods = handlers[group as keyof Engine] as Record<
      string,
      (input: never) => Promise<unknown>
    >
    const handle = methods[name]
    if (!handle) throw new Error('Missing handler for ' + group + '.' + name)
    methods[name] = async (input) => {
      validate(input)
      return handle(input)
    }
  }
  return handlers
}

// Bind trusted identity only after the host has verified access to this scope.
export function createReserve(config: ReserveOptions): Reserve {
  const { storage, clock, newId, rules = {} } = config
  requireThat(typeof storage === 'function', 'invalid_storage_factory')
  const { policies: defaults, transitions, dispatch } = configure(config)
  const settings = { ...rules }
  return {
    dispatch,
    forRequest({
      scope,
      principal,
      owner = principal,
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
      return createReservationEngine({
        ...settings,
        storage: storage(id(scope)),
        actor: owner,
        principal,
        clock,
        newId,
        timezone,
        providers,
        policies: [...defaults, ...policies],
        transitionPolicies: [...transitions, ...transitionPolicies],
        allowDurationOverride: grants.allowDurationOverride === true,
        allowOffGrid: grants.allowOffGrid === true,
        allowExpiredReschedule: grants.allowExpiredReschedule === true,
      })
    },
    forAdmin({ scope, grants }) {
      requireThat(grants?.manageCatalog === true, 'forbidden', 403)
      return createAdmin(storage(id(scope)), { clock })
    },
  }
}
