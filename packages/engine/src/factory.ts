import { bindOperations } from './execution.js'
import { constraints } from './constraints.js'
import { configurationFields, setting } from './configuration.js'
import { compileDelivery } from './events.js'
import { outboxTargets } from './outbox.js'
import { definitions, type Offering } from './definitions.js'
import type { EngineOptions, ReserveOptions, Options, Storage, RequestContext } from './types.js'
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
  }: Omit<EngineOptions, 'storage' | 'observe'>,
  offering?: Offering,
  outbox?: Options['outbox'],
  extensions?: Omit<ReturnType<typeof configure>, 'consumers'>,
): Options {
  const { settings, calendars } = extensions ?? constraints(localRules, [])
  validateTimezone(timezone)
  const rules = registry(policies, transitionPolicies, extensions?.defaults)
  requireThat(externalBusy === undefined, 'use_calendar_snapshots')
  return {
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
    newId: () => id(newId()),
    principal: id(principal),
    providers: calendarFacts(providers),
  }
}

// Request-bound adapters compile the registry once and inject a fresh transaction per request.
export function compile(config: Omit<ReserveOptions, 'storage'>) {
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
  const bindDelivery = consumers.size || config.delivery !== undefined
    ? compileDelivery(consumers, { clock, observe, delivery: config.delivery })
    : undefined
  const targets = outboxTargets(config.outbox)
  const { select, catalog } = definitions(config.definitions)
  function request(
    { scope, principal, owner = principal, grants = {} }: Pick<
      RequestContext, 'principal' | 'owner' | 'grants'
    > & { scope?: string },
    { offering, timezone, providers, policies, transitionPolicies }: Pick<
      RequestContext, 'offering' | 'timezone' | 'providers' | 'policies' | 'transitionPolicies'
    >,
  ) {
    return requestOptions(
      {
        actor: owner, principal, clock, newId, timezone, providers, policies, transitionPolicies,
        allowDurationOverride: grants.allowDurationOverride === true,
        allowOffGrid: grants.allowOffGrid === true,
        allowExpiredReschedule: grants.allowExpiredReschedule === true,
      },
      select(offering),
      targets && { scope: id(scope), targets },
      extensions,
    )
  }
  return { request, clock, observe, bindDelivery, catalog, settings: extensions.settings }
}

// A series can bind both the journal and a move overlay. Resolve request facts
// only after receipt replay and share them across those bindings.
export function prepareSeriesRequest({
  rules, plugins, policies, transitionPolicies, definitions, outbox, observe, clock = Date.now,
  scope, actor, timezone = 'UTC', providers, offering,
}: Omit<ReserveOptions, 'storage' | 'delivery' | 'newId'> &
  Pick<RequestContext, 'timezone' | 'providers' | 'offering'> &
  { actor: string; scope?: string }) {
  const { request } = compile({
    rules, plugins, policies, transitionPolicies, definitions, outbox, observe, clock,
  })
  const principal = id(actor)
  let resolved: Options | undefined
  function options() {
    return (resolved ??= request({ scope, principal }, { timezone, providers, offering }))
  }
  function api(storage: Storage) {
    id(scope)
    return bindOperations(storage, options(), observe)
  }
  return { options, api, actor, timezone, offering, clock, observe }
}
