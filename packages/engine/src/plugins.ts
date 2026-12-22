import { configurationFields, configurationId, setting } from './configuration.js'
import { compileConstraints } from './constraints.js'
import type { BookingPolicy, EventConsumer, PolicySet, ReservePlugin, TransitionPolicy } from './extensions.js'
import type { ReserveOptions } from './types.js'

type Registry = Required<PolicySet>
export type Handlers = Map<string, EventConsumer['deliver']>

export function registerConsumers(
  consumers: readonly EventConsumer[],
  path = 'consumers',
  handlers: Handlers = new Map(),
) {
  setting(Array.isArray(consumers), path, 'invalid_consumers')
  for (const [index, consumer] of consumers.entries()) {
    const at = path + '[' + index + ']'
    configurationFields(consumer, at, ['name', 'deliver'])
    const { name, deliver } = consumer
    configurationId(name, at + '.name')
    setting(!handlers.has(name), at + '.name', 'invalid_consumer')
    setting(typeof deliver === 'function', at + '.deliver', 'invalid_consumer')
    handlers.set(name, deliver)
  }
  return handlers
}

function checkPolicy(
  rule: BookingPolicy | TransitionPolicy,
  path: string,
  codes: Set<string>,
  transition: boolean,
) {
  const error = transition ? 'invalid_transition_policy' : 'invalid_policy'
  setting(
    typeof rule.code === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(rule.code),
    path + '.code',
    error,
  )
  setting(!codes.has(rule.code), path + '.code', transition ? error : 'non_unique_policy_code')
  setting(typeof rule.allows === 'function', path + '.allows', error)
  codes.add(rule.code)
}

export function registry(
  policies?: PolicySet,
  base?: Registry,
  plugins: readonly ReservePlugin[] = [],
): Registry {
  if (base && policies === undefined && !plugins.length) return base
  const booking: BookingPolicy[] = [...(base?.booking ?? [])]
  const transition: TransitionPolicy[] = [...(base?.transition ?? [])]
  const codes = new Set([...booking, ...transition].map(rule => rule.code))
  function add(input: PolicySet, path: string) {
    configurationFields(input, path, ['booking', 'transition'])
    const { booking: plans = [], transition: changes = [] } = input
    setting(Array.isArray(plans), path + '.booking', 'invalid_policies')
    setting(Array.isArray(changes), path + '.transition', 'invalid_policies')
    for (const [index, policy] of plans.entries()) {
      const at = path + '.booking[' + index + ']'
      configurationFields(policy, at, ['code', 'allows', 'holdUntil', 'allowsSelection'])
      checkPolicy(policy, at, codes, false)
      const { code, allows, holdUntil, allowsSelection } = policy
      setting(
        allowsSelection === undefined || typeof allowsSelection === 'function',
        at + '.allowsSelection',
        'invalid_policy',
      )
      setting(
        holdUntil === undefined || typeof holdUntil === 'function',
        at + '.holdUntil',
        'invalid_policy',
      )
      booking.push(Object.freeze({ code, allows, holdUntil, allowsSelection }))
    }
    for (const [index, rule] of changes.entries()) {
      const at = path + '.transition[' + index + ']'
      configurationFields(rule, at, ['code', 'actions', 'allows'])
      checkPolicy(rule, at, codes, true)
      const { code, allows, actions } = rule
      if (actions !== undefined) {
        const error = 'invalid_transition_action'
        setting(Array.isArray(actions) && actions.length > 0, at + '.actions', error)
        for (const [i, action] of actions.entries()) {
          setting(
            ['confirm', 'cancel', 'release', 'reschedule', 'convert'].includes(action) &&
              actions.indexOf(action) === i,
            at + '.actions[' + i + ']',
            error,
          )
        }
      }
      transition.push(Object.freeze({ code, allows, actions: actions && Object.freeze([...actions]) }))
    }
  }
  if (policies !== undefined) add(policies, 'policies')
  for (const [index, plugin] of plugins.entries()) {
    if (plugin.policies !== undefined) add(plugin.policies, 'plugins[' + index + '].policies')
  }
  return { booking, transition }
}

// Resolve the extension set once. Plugins never receive a storage connection.
export function configure(config: Omit<ReserveOptions, 'storage'>) {
  configurationFields(config, '', [
    'clock',
    'newId',
    'observe',
    'settings',
    'constraints',
    'definitions',
    'delivery',
    'outbox',
    'plugins',
    'policies',
  ])
  const { settings, constraints, plugins = [], policies } = config
  setting(Array.isArray(plugins), 'plugins', 'invalid_plugins')
  const names = new Set<string>()
  const consumers: Handlers = new Map()
  for (const [index, plugin] of plugins.entries()) {
    const path = 'plugins[' + index + ']'
    configurationFields(plugin, path, [
      'name',
      'constraints',
      'policies',
      'consumers',
    ])
    const name = configurationId(plugin.name, path + '.name')
    setting(!names.has(name), path + '.name', 'duplicate_plugin')
    names.add(name)
    if (plugin.consumers !== undefined) registerConsumers(plugin.consumers, path + '.consumers', consumers)
  }
  return {
    ...compileConstraints(settings, constraints, plugins),
    defaults: registry(policies, undefined, plugins),
    consumers,
  }
}
