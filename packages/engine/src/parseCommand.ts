import {
  id, instant, normalizePlan, requireThat, type BookingPlan, type NormalizedPlan,
} from '@akariworks/reserve-contracts'
import type { Action } from './lifecycle.js'
import type { Options } from './types.js'

type CommandInput = {
  key?: string
  id?: string
  revision?: number
  startTime?: string
  plan?: BookingPlan
  autoAssign?: string
}

type Creation = {
  action: 'create' | 'hold'
  plan: NormalizedPlan
  autoAssign?: string
  claimId?: never
  revision?: never
  startTime?: never
}
type Existing = { claimId: string; revision: number; autoAssign?: never }
type Move = { plan: NormalizedPlan; startTime?: never } | { plan?: never; startTime: string }

export type Change = Creation | Existing & (
  | { action: 'confirm' | 'cancel' | 'release'; plan?: never; startTime?: never }
  | { action: 'convert'; plan?: NormalizedPlan; startTime?: never }
  | ({ action: 'reschedule' } & Move)
)
export type Command = Change & { key: string; intent: string }

export function parseChange(action: Action, input: CommandInput): Change {
  if (action === 'create' || action === 'hold') {
    requireThat(input.plan !== undefined)
    const plan = normalizePlan(input.plan)
    const autoAssign = input.autoAssign === undefined ? undefined : id(input.autoAssign)
    if (autoAssign) requireThat(plan.definition, 'invalid_assignment')
    return { action, plan, autoAssign }
  }

  const claimId = id(input.id)
  const { revision } = input
  requireThat(revision !== undefined && Number.isSafeInteger(revision) && revision > 0)
  if (action === 'reschedule') {
    if (input.startTime !== undefined) {
      requireThat(input.plan === undefined)
      return { action, claimId, revision, startTime: instant(input.startTime) }
    }
    requireThat(input.plan !== undefined)
    return { action, claimId, revision, plan: normalizePlan(input.plan) }
  }
  if (action === 'convert' && input.plan !== undefined) {
    return { action, claimId, revision, plan: normalizePlan(input.plan) }
  }
  return { action, claimId, revision }
}

export function parseCommand(action: Action, input: CommandInput, options: Options): Command {
  const key = id(input.key)
  const change = parseChange(action, input)
  const { claimId, revision, plan, startTime } = change
  // Receipts belong to the principal. Changing the beneficiary changes the request.
  const identity: unknown[] = [options.actor, action, claimId, revision, plan ?? startTime]
  if (change.autoAssign) identity.push({ autoAssign: change.autoAssign })
  const intent = JSON.stringify(options.offering ? [...identity, options.offering.id] : identity)
  return { ...change, key, intent }
}
