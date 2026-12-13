import { setting } from './configuration.js'
import { constraints } from './constraints.js'
import { prepareTransitions } from './transitions.js'
import { fields, id, requireThat } from '@reserve/contracts'
import { preparePolicies } from './domain/bookingPolicies.js'
import type { EngineOptions, ReserveOptions, Options } from './types.js'

type Registry = Pick<Options, 'policies' | 'transitionPolicies'>

export function registry(
  policies: EngineOptions['policies'] = [],
  transitions: EngineOptions['transitionPolicies'] = [],
  base?: Registry,
): Registry {
  requireThat(Array.isArray(policies) && Array.isArray(transitions), 'invalid_policies')
  if (base && policies.length === 0 && transitions.length === 0) return base
  const codes = new Set<string>()
  if (base) {
    for (const { code } of [...base.policies, ...base.transitionPolicies]) {
      if (code) codes.add(code)
    }
  }
  const prepared = preparePolicies(policies, codes)
  const compiled = prepareTransitions(transitions, codes)
  if (!base) return { policies: prepared, transitionPolicies: compiled }
  return {
    policies: [...base.policies, ...prepared],
    transitionPolicies: [...base.transitionPolicies, ...compiled],
  }
}

// Resolve the extension set once. Plugins never receive a storage connection.
export function configure({
  rules = {},
  plugins = [],
  policies = [],
  transitionPolicies = [],
}: Omit<ReserveOptions, 'storage'>) {
  setting(Array.isArray(policies), 'policies')
  setting(Array.isArray(transitionPolicies), 'transitionPolicies')
  requireThat(Array.isArray(plugins), 'invalid_plugins')
  const names = new Set<string>()
  for (const plugin of plugins) {
    fields(plugin, ['name', 'constraints', 'policies', 'transitionPolicies', 'consumers'])
    const name = id(plugin.name)
    requireThat(!names.has(name), 'duplicate_plugin')
    names.add(name)
    for (const list of [plugin.policies, plugin.transitionPolicies, plugin.consumers]) {
      requireThat(list === undefined || Array.isArray(list), 'invalid_plugin')
    }
  }
  const transitions = [...transitionPolicies, ...plugins.flatMap((p) => p.transitionPolicies ?? [])]
  const defaults = registry([...policies, ...plugins.flatMap((p) => p.policies ?? [])], transitions)
  const consumers = plugins.flatMap((p) => p.consumers ?? [])
  return {
    ...constraints(rules, plugins),
    defaults,
    consumers,
  }
}
