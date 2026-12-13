import { fields, id, requireThat } from '@reserve/contracts'
import { preparePolicies } from './domain/bookingPolicies.js'
import { createEventDispatcher } from './events.js'
import type { ReserveOptions } from './types.js'

// Resolve the extension set once. Plugins never receive a storage connection.
export function configure({
  plugins = [],
  policies = [],
  transitionPolicies = [],
}: ReserveOptions) {
  requireThat(Array.isArray(plugins), 'invalid_plugins')
  const names = new Set<string>()
  for (const plugin of plugins) {
    fields(plugin, ['name', 'policies', 'transitionPolicies', 'consumers'])
    const name = id(plugin.name)
    requireThat(!names.has(name), 'duplicate_plugin')
    names.add(name)
    for (const list of [plugin.policies, plugin.transitionPolicies, plugin.consumers]) {
      requireThat(list === undefined || Array.isArray(list), 'invalid_plugin')
    }
  }
  const transitions = [...transitionPolicies, ...plugins.flatMap((p) => p.transitionPolicies ?? [])]
  requireThat(
    transitions.every((p) => typeof p === 'function'),
    'invalid_transition_policy',
  )
  const consumers = plugins.flatMap((p) => p.consumers ?? [])
  return {
    policies: preparePolicies([...policies, ...plugins.flatMap((p) => p.policies ?? [])]),
    transitions,
    dispatch: consumers.length ? createEventDispatcher(consumers) : undefined,
  }
}
