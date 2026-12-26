import { requireThat, ReservationError } from '@akariworks/reserve-contracts'
import type { Change } from './parseCommand.js'
import type { Reader, Options, LockedCatalog } from './types.js'
import { transitionCheck } from './transitions.js'
import { nextState, requireTransition, type Claim } from './lifecycle.js'
import { fingerprint, moveShape, shiftPlan } from './plan.js'
import { current, decisionTime } from './facts.js'
import { assignmentFor } from './assignment.js'
import { assess, prepare } from './planning.js'

function resolvePlan(command: Change, old?: Claim) {
  if (command.plan) return command.plan
  if (command.action !== 'convert' && !command.startTime) return
  requireThat(old?.plan, 'plan_required', 409)
  return command.startTime ? shiftPlan(old.plan, command.startTime) : old.plan
}

export async function loadChange(
  reader: Reader,
  options: Options,
  command: Change,
  catalog?: Partial<LockedCatalog>,
) {
  const old = await current(reader, command, options)
  const plan = resolvePlan(command, old)
  const prepared = plan && (await prepare(reader, plan, options, old, catalog?.services))
  return {
    command,
    assignment: prepared && assignmentFor(prepared, command.autoAssign),
    old,
    prepared,
    resources: catalog?.resources,
    options: prepared?.options ?? options,
  }
}

export type LoadedChange = Awaited<ReturnType<typeof loadChange>>

export async function evaluateChange(
  reader: Reader,
  { command, old, prepared, resources, options, assignment }: LoadedChange,
) {
  const { action } = command
  const result = prepared
    ? await assess(reader, prepared, command.claimId, resources, assignment)
    : undefined
  const now = result?.now ?? decisionTime(options)
  const transition = action === 'hold' || action === 'create' ? undefined : action
  if (transition) {
    requireThat(old)
    requireTransition(old, transition, now, options)
  }

  // Check hold identity before reporting availability, then verify allocated units.
  if (old && action === 'convert' && prepared)
    requireThat(fingerprint(old.lines) === fingerprint(prepared.lines), 'hold_mismatch', 409)
  if (result?.reason) reject(result.reason, result.policy ? 422 : 409, result.policy)
  const lines = result?.lines ?? old?.lines
  requireThat(lines)
  if (old && command.startTime && prepared)
    requireThat(
      moveShape(old.lines, prepared.catalog) === moveShape(lines, prepared.catalog),
      'catalog_changed',
      409,
    )
  if (old && action === 'convert')
    requireThat(fingerprint(old.lines, true) === fingerprint(lines, true), 'hold_mismatch', 409)

  const next = nextState(action, old, lines, now, options)
  if (old && transition) {
    const issue = transitionCheck(options, transition, now, old)?.(next)
    if (issue) reject(issue.reason, 403, issue.policy)
  }
  return { next, now, plan: result?.plan ?? old?.plan }
}

function reject(reason: string, status: number, policy?: string): never {
  const error = new ReservationError(reason, status)
  if (policy) Object.defineProperty(error, 'cause', { value: { policy } })
  throw error
}
