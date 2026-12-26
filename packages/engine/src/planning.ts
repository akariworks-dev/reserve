import { DAY_MS } from './domain/units.js'
import type { Claim } from './lifecycle.js'
import type { Reader, Options, LockedCatalog } from './types.js'
import { requireThat, type NormalizedPlan } from '@akariworks/reserve-contracts'
import { rankCandidates, type Assignment } from './assignment.js'
import { planIntent } from './plan.js'
import { unique, validateService } from './rules.js'
import { forPlan } from './definitions.js'
import { loadSnapshot } from './facts.js'

// Keep the plan and the version that produced its allocations together.
export async function prepare(
  reader: Reader,
  plan: NormalizedPlan,
  options: Options,
  old?: Claim,
  services?: LockedCatalog['services'],
) {
  options = forPlan(options, old, plan)
  const ids = unique(plan.steps.map((step) => step.serviceId))
  const catalog = services ?? (await reader.services(ids))
  ids.forEach((key) => validateService(catalog.get(key), options.maxFlexibleDuration))
  const lines = planIntent(plan, catalog, options)
  let from = Infinity
  let to = -Infinity
  for (const line of lines) {
    from = Math.min(from, line.blockedStart)
    to = Math.max(to, line.blockedEnd)
  }
  requireThat(to - from <= 93 * DAY_MS, 'plan_too_long')
  return { options, plan, catalog, lines, from, to }
}

// A locked catalog can contain resources for other steps or old allocations.
export function selectedResources(locked: LockedCatalog['resources'], ids: string[]) {
  return new Map(ids.map(id => {
    const resource = locked.get(id)
    requireThat(resource, 'catalog_changed', 409)
    return [id, resource] as const
  }))
}

export async function assess(
  reader: Reader,
  prepared: Awaited<ReturnType<typeof prepare>>,
  exclude?: string | Claim,
  locked?: LockedCatalog['resources'],
  assignment?: Assignment,
) {
  const { options, plan, catalog, lines, from, to } = prepared
  // Moves also lock the old resources. Only the proposed plan needs occupancy.
  const ids = unique([...lines.map((line) => line.resource), ...(assignment?.ids ?? [])])
  const resources = locked ? selectedResources(locked, ids) : await reader.resources(ids)
  const data = await loadSnapshot(reader, resources, from, to, options, exclude, { loadWindow: assignment })
  function check(candidate: NormalizedPlan, proposed: typeof lines) {
    const issue = data.evaluate(proposed, catalog, candidate)
    return {
      plan: candidate,
      reason: issue?.reason,
      policy: issue?.policy,
      now: data.now,
      lines: issue ? [] : proposed.map(data.allocate),
    }
  }
  if (!assignment) return check(plan, lines)
  // Vary only the explicitly delegated step. Every choice must pass the same
  // complete decision, including simultaneous allocations and host policies.
  const { index } = assignment
  const step = plan.steps[index]
  const lineIndex = lines.findIndex((line) => line.stepId === step.id && !line.required)
  const required = catalog.get(step.serviceId)!.requiredResources
  let firstIssue
  for (const id of rankCandidates(assignment, data, resources)) {
    const steps = [...plan.steps]
    steps[index] = { ...step, resourceIds: [id] }
    const candidate = { ...plan, steps }
    // Only the person changes. If either person is also a mandatory
    // resource, let the canonical expansion handle deduplication and order.
    let proposed = lines
    if (id !== step.resourceIds[0]) {
      if (lineIndex < 0 || required.includes(id)) {
        proposed = planIntent(candidate, catalog, options)
      } else {
        proposed = [...lines]
        proposed[lineIndex] = { ...lines[lineIndex], resource: id }
      }
    }
    const result = check(candidate, proposed)
    if (!result.reason) return result
    firstIssue ??= result
  }
  requireThat(firstIssue, 'invalid_assignment')
  return firstIssue
}
