import { configurationFields, configurationId, setting } from './configuration.js'
import { constraints } from './constraints.js'
import type { BookingPolicy, EventConsumer, ReservePlugin, TransitionRule } from './extensions.js'
import type { CompiledTransition } from './transitions.js'
import type { EngineOptions, ReserveOptions, Options } from './types.js'

type Registry = Pick<Options, 'policies' | 'transitionPolicies'>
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
  rule: BookingPolicy | TransitionRule,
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
  policies: EngineOptions['policies'] = [],
  transitions: EngineOptions['transitionPolicies'] = [],
  base?: Registry,
  plugins: readonly ReservePlugin[] = [],
): Registry {
  setting(Array.isArray(policies), 'policies', 'invalid_policies')
  setting(Array.isArray(transitions), 'transitionPolicies', 'invalid_policies')
  if (base && policies.length === 0 && transitions.length === 0 && !plugins.length) return base
  const prepared: BookingPolicy[] = [...(base?.policies ?? [])]
  const compiled: CompiledTransition[] = [...(base?.transitionPolicies ?? [])]
  const codes = new Set<string>()
  for (const { code } of [...prepared, ...compiled]) {
    if (code) codes.add(code)
  }
  const sources = [
    { policies, transitionPolicies: transitions, prefix: '' },
    ...plugins.map((plugin, index) => ({
      policies: plugin.policies ?? [],
      transitionPolicies: plugin.transitionPolicies ?? [],
      prefix: 'plugins[' + index + '].',
    })),
  ]
  for (const source of sources) {
    for (const [index, policy] of source.policies.entries()) {
      const path = source.prefix + 'policies[' + index + ']'
      configurationFields(policy, path, ['code', 'allows', 'holdUntil', 'allowsSelection'])
      checkPolicy(policy, path, codes, false)
      const { code, allows, holdUntil, allowsSelection } = policy
      setting(
        allowsSelection === undefined || typeof allowsSelection === 'function',
        path + '.allowsSelection',
        'invalid_policy',
      )
      setting(
        holdUntil === undefined || typeof holdUntil === 'function',
        path + '.holdUntil',
        'invalid_policy',
      )
      prepared.push(Object.freeze({ code, allows, holdUntil, allowsSelection }))
    }
  }
  for (const source of sources) {
    for (const [index, rule] of source.transitionPolicies.entries()) {
      if (typeof rule === 'function') {
        compiled.push({ allows: rule })
        continue
      }
      const path = source.prefix + 'transitionPolicies[' + index + ']'
      configurationFields(rule, path, ['code', 'actions', 'allows'])
      checkPolicy(rule, path, codes, true)
      const { code, allows, actions } = rule
      if (actions !== undefined) {
        const error = 'invalid_transition_action'
        setting(Array.isArray(actions) && actions.length > 0, path + '.actions', error)
        for (const [i, action] of actions.entries()) {
          setting(
            ['confirm', 'cancel', 'release', 'reschedule', 'convert'].includes(action) &&
              actions.indexOf(action) === i,
            path + '.actions[' + i + ']',
            error,
          )
        }
      }
      compiled.push({ code, allows, actions: actions && [...actions] })
    }
  }
  return { policies: prepared, transitionPolicies: compiled }
}

// Resolve the extension set once. Plugins never receive a storage connection.
export function configure({
  rules = {},
  plugins = [],
  policies = [],
  transitionPolicies = [],
}: Omit<ReserveOptions, 'storage'>) {
  setting(Array.isArray(plugins), 'plugins', 'invalid_plugins')
  const names = new Set<string>()
  const consumers: Handlers = new Map()
  for (const [index, plugin] of plugins.entries()) {
    const path = 'plugins[' + index + ']'
    configurationFields(plugin, path, [
      'name',
      'constraints',
      'policies',
      'transitionPolicies',
      'consumers',
    ])
    const name = configurationId(plugin.name, path + '.name')
    setting(!names.has(name), path + '.name', 'duplicate_plugin')
    names.add(name)
    for (const key of ['policies', 'transitionPolicies', 'consumers'] as const) {
      setting(
        plugin[key] === undefined || Array.isArray(plugin[key]),
        path + '.' + key,
        'invalid_plugin',
      )
    }
    if (plugin.consumers) registerConsumers(plugin.consumers, path + '.consumers', consumers)
  }
  return {
    ...constraints(rules, plugins),
    defaults: registry(policies, transitionPolicies, undefined, plugins),
    consumers,
  }
}
