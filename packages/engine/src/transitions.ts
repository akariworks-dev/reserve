import { fields, requireThat } from '@reserve/contracts'
import type { Claim, ProposedState, Transition, TransitionPolicy } from './lifecycle.js'
import { PolicyFailure } from './domain/bookingPolicies.js'

export type TransitionRule = Readonly<{
  code: string
  actions?: readonly Transition[]
  allows: TransitionPolicy
}>
export type CompiledTransition = Omit<TransitionRule, 'code'> & { code?: string }

export function prepareTransitions(
  input: readonly (TransitionPolicy | TransitionRule)[],
  codes: Set<string>,
) {
  requireThat(Array.isArray(input), 'invalid_transition_policy')
  return input.map((rule: TransitionPolicy | TransitionRule): CompiledTransition => {
    if (typeof rule === 'function') return { allows: rule }
    fields(rule, ['code', 'actions', 'allows'])
    const { code, actions, allows } = rule
    requireThat(
      typeof code === 'string' &&
        /^[a-z][a-z0-9_]{0,63}$/.test(code) &&
        !codes.has(code) &&
        typeof allows === 'function',
      'invalid_transition_policy',
    )
    codes.add(code)
    if (actions !== undefined)
      requireThat(
        Array.isArray(actions) &&
          actions.length > 0 &&
          actions.every((action) =>
            ['confirm', 'cancel', 'release', 'reschedule', 'convert'].includes(action),
          ) &&
          new Set(actions).size === actions.length,
        'invalid_transition_action',
      )
    return { code, allows, actions: actions && [...actions] }
  })
}

export function transitionIssue(
  rules: readonly CompiledTransition[],
  action: Transition,
  nowMs: number,
  claim: Claim,
  proposed: ProposedState,
) {
  for (const { actions, allows, code } of rules) {
    if (actions && !actions.includes(action)) continue
    try {
      const result: unknown = allows({
        action,
        nowMs,
        claim: structuredClone(claim),
        proposed: structuredClone(proposed),
      })
      if (result === false) return { reason: 'transition_denied', policy: code }
      if (result instanceof Promise) void result.catch(() => {})
      if (result !== true)
        throw new TypeError('Transition policies must return a synchronous boolean')
    } catch (cause) {
      if (code) throw new PolicyFailure(code, { cause })
      throw cause
    }
  }
}
