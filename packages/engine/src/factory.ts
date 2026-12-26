import { bindOperations } from './execution.js'
import { compileConstraints } from './constraints.js'
import { configurationFields, setting } from './configuration.js'
import { compileDelivery } from './events.js'
import { outboxTargets } from './outbox.js'
import { definitions, type Offering } from './definitions.js'
import type { EngineOptions, ReserveOptions, Options, BookingStorage, RequestContext } from './types.js'
import { id, requireThat, type Engine } from '@akariworks/reserve-contracts'
import { validateTimezone } from './utilities/timezoneUtils.js'
import { calendarFacts } from './facts.js'
import { configure, registry } from './plugins.js'

export function createReservationEngine(input: EngineOptions): Engine {
  const { storage, observe, ...options } = input
  return bindOperations(storage, requestOptions(options), observe)
}

function requestOptions(
  {
    actor,
    timezone = 'UTC',
    policies,
    clock = Date.now,
    allowDurationOverride = false,
    allowOffGrid = false,
    allowExpiredReschedule = false,
    principal = actor,
    providers = [],
    externalBusy,
    newId = () => globalThis.crypto.randomUUID(),
    ...local
  }: Omit<EngineOptions, 'storage' | 'observe'>,
  offering?: Offering,
  outbox?: Options['outbox'],
  extensions?: Omit<ReturnType<typeof configure>, 'consumers'>,
): Options {
  if (!extensions) configurationFields(local, '', ['settings', 'constraints'])
  const { settings, calendars } = extensions ?? compileConstraints(local.settings, local.constraints)
  validateTimezone(timezone)
  requireThat(externalBusy === undefined, 'use_calendar_snapshots')
  return {
    ...settings,
    offering,
    outbox,
    allowDurationOverride,
    allowOffGrid: allowOffGrid === true,
    allowExpiredReschedule: allowExpiredReschedule === true,
    policies: registry(policies, extensions?.defaults),
    requiredCalendars: calendars,
    actor: id(actor),
    clock,
    timezone,
    newId: () => id(newId()),
    principal: id(principal),
    providers: calendarFacts(providers),
  }
}

// Request-bound adapters compile the registry once and inject a fresh transaction per request.
export function compile(config: Omit<ReserveOptions, 'storage'>) {
  const { consumers, ...extensions } = configure(config)
  const { clock, newId, observe } = config
  for (const [key, fn] of Object.entries({ clock, newId, observe })) {
    setting(fn === undefined || typeof fn === 'function', key)
  }
  const bindDelivery = consumers.size || config.delivery !== undefined
    ? compileDelivery(consumers, { clock, observe, delivery: config.delivery })
    : undefined
  const targets = outboxTargets(config.outbox)
  const { select, catalog } = definitions(config.definitions)
  function request(
    { scope, principal, owner = principal, grants = {} }: Pick<
      RequestContext, 'principal' | 'owner' | 'grants'
    > & { scope?: string },
    { offering, timezone, providers, policies }: Pick<
      RequestContext, 'offering' | 'timezone' | 'providers' | 'policies'
    >,
  ) {
    return requestOptions(
      {
        actor: owner, principal, clock, newId, timezone, providers, policies,
        allowDurationOverride: grants.allowDurationOverride === true,
        allowOffGrid: grants.allowOffGrid === true,
        allowExpiredReschedule: grants.allowExpiredReschedule === true,
      },
      select(offering),
      targets && { scope: id(scope), targets },
      extensions,
    )
  }
  function series(input: SeriesInput) {
    return bindSeries(request, clock ?? Date.now, observe, input)
  }
  return { request, series, clock, observe, bindDelivery, catalog, settings: extensions.settings }
}

export type SeriesInput = Pick<RequestContext, 'timezone' | 'providers' | 'offering'> &
  { actor: string; scope?: string; requestPolicies?: RequestContext['policies'] }

// Series adapters supply a reader, journal or pool alongside engine options.
// Inspect keys without spreading a journal class or invoking request getters.
const seriesFields = new Set([
  'settings', 'constraints', 'plugins', 'policies', 'definitions', 'outbox', 'observe', 'clock',
  'scope', 'actor', 'timezone', 'providers', 'offering', 'requestPolicies',
  'storage', 'transaction', 'pool', 'onTransaction',
])

export type SeriesRequest = {
  options: () => Options
  api: (storage: BookingStorage) => Engine
  actor: string
  timezone: string
  offering: string | undefined
  clock: () => number
  observe: ReserveOptions['observe']
}

// A series can bind both the journal and a move overlay. Resolve request facts
// only after receipt replay and share them across those bindings.
export function prepareSeriesRequest(input: Omit<ReserveOptions, 'storage' | 'delivery' | 'newId'> &
  SeriesInput): SeriesRequest {
  for (const key of Object.keys(input)) setting(seriesFields.has(key), key, 'unknown_field')
  const {
    settings, constraints, plugins, policies, definitions, outbox, observe, clock = Date.now,
  } = input
  return compile({
    settings, constraints, plugins, policies, definitions, outbox, observe, clock,
  }).series(input)
}

function bindSeries(
  request: ReturnType<typeof compile>['request'],
  clock: () => number,
  observe: ReserveOptions['observe'],
  { scope, actor, timezone = 'UTC', providers, offering, requestPolicies }: SeriesInput,
) {
  const principal = id(actor)
  let resolved: Options | undefined
  function options() {
    return (resolved ??= request({ scope, principal }, { timezone, providers, offering, policies: requestPolicies }))
  }
  function api(storage: BookingStorage) {
    id(scope)
    return bindOperations(storage, options(), observe)
  }
  return { options, api, actor, timezone, offering, clock, observe }
}
