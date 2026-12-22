import type { NormalizedStep } from '@akariworks/reserve-contracts'
import { visitEpoch } from './domain/time.js'
import type { Allocation } from './plan.js'
import type { Options } from './types.js'
import type { Claim, ProposedState } from './lifecycle.js'
import type {
  PolicyAllocation,
  Transition,
  TransitionContext,
} from './extensions.js'
import { allowsPolicy } from './domain/bookingPolicies.js'

// Project storage rows onto the public fields, including nested data. Each rule
// gets independent arrays even when a JavaScript callback mutates its copy.
function allocation(line: Allocation, startMs: number, endMs: number): PolicyAllocation {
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
    startMs,
    endMs,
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

function step(row: NormalizedStep) {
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

function snapshot(claim: Claim, lines: PolicyAllocation[]): TransitionContext['claim'] {
  const { id, revision, status, expiresAt, actor, plan, bindings } = claim
  const definition = plan?.definition
  return {
    id,
    revision,
    status,
    expiresAt,
    actor,
    lines: lines.map((line) => ({ ...line })),
    ...(plan && {
      plan: {
        steps: plan.steps.map(step),
        ...(definition && { definition: { id: definition.id, version: definition.version } }),
      },
    }),
    ...(bindings && { bindings: bindings.map(({ key, stepId }) => ({ key, stepId })) }),
  }
}

// Storage may contain legacy rows without step IDs. Trust only the ISO fields.
function resolve(lines: Allocation[], epoch: (iso: string) => number) {
  return lines.map((line) => allocation(line, epoch(line.startTime), epoch(line.endTime)))
}

export function transitionCheck(
  options: Options,
  action: Transition,
  nowMs: number,
  claim: Claim,
) {
  const rules = options.policies.transition.filter((p) => !p.actions || p.actions.includes(action))
  if (!rules.length) return
  const epoch = visitEpoch()
  // Only the previous state is shared across candidates in a replacement search.
  let previous: PolicyAllocation[] | undefined
  return (proposed: ProposedState, inspected?: PolicyAllocation[]) => {
    const prior = (previous ??= resolve(claim.lines, epoch))
    const next = inspected ?? (claim.lines === proposed.lines ? prior : resolve(proposed.lines, epoch))
    for (const { allows, code } of rules) {
      const accepted = allowsPolicy(code, () =>
        allows({
          action,
          nowMs,
          timeZone: options.timezone,
          claim: snapshot(claim, prior),
          proposed: {
            status: proposed.status,
            expiresAt: proposed.expiresAt,
            lines: next.map((line) => allocation(line, line.startMs, line.endMs)),
          },
        }),
      )
      if (!accepted) return { reason: 'transition_denied', policy: code }
    }
  }
}
