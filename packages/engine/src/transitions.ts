import type { Claim, ProposedState } from './lifecycle.js'
import type {
  PolicyAllocation,
  PolicyStep,
  Transition,
  TransitionContext,
  TransitionRule,
} from './extensions.js'
import { allowsPolicy } from './domain/bookingPolicies.js'

export type CompiledTransition = Omit<TransitionRule, 'code'> & { code?: string }

// Project storage rows onto the public fields, including nested data. Each rule
// gets independent arrays even when a JavaScript callback mutates its copy.
function allocation(line: PolicyAllocation): PolicyAllocation {
  const {
    service,
    resource,
    startTime,
    endTime,
    guestCount,
    blockedStart,
    blockedEnd,
    units,
    stepId,
    role,
    required,
  } = line
  return {
    service,
    resource,
    startTime,
    endTime,
    guestCount,
    blockedStart,
    blockedEnd,
    units,
    ...(stepId !== undefined && { stepId }),
    ...(role !== undefined && { role }),
    ...(required !== undefined && { required }),
  }
}

function step(row: PolicyStep): PolicyStep {
  const { id, serviceId, startTime, resourceIds, guestCount, endTime, durationMinutes } = row
  return {
    id,
    serviceId,
    startTime,
    resourceIds: [...resourceIds],
    guestCount,
    ...(endTime !== undefined && { endTime }),
    ...(durationMinutes !== undefined && { durationMinutes }),
  }
}

function snapshot(claim: Claim): TransitionContext['claim'] {
  const { id, revision, status, expiresAt, actor, lines, plan, bindings } = claim
  const definition = plan?.definition
  return {
    id,
    revision,
    status,
    expiresAt,
    actor,
    lines: lines.map(allocation),
    ...(plan && {
      plan: {
        steps: plan.steps.map(step),
        ...(definition && { definition: { id: definition.id, version: definition.version } }),
      },
    }),
    ...(bindings && { bindings: bindings.map(({ key, stepId }) => ({ key, stepId })) }),
  }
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
    const accepted = allowsPolicy(code, () =>
      allows({
        action,
        nowMs,
        claim: snapshot(claim),
        proposed: {
          status: proposed.status,
          expiresAt: proposed.expiresAt,
          lines: proposed.lines.map(allocation),
        },
      }),
    )
    if (!accepted) return { reason: 'transition_denied', policy: code }
  }
}
