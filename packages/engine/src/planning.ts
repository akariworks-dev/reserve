import type { Claim } from './lifecycle.js'
import type { Reader, Options } from './types.js'
import type { NormalizedPlan } from './input.js'
import { requireThat } from '@reserve/contracts'
import { planIntent } from './plan.js'
import { unique, validateService } from './rules.js'
import { forPlan } from './definitions.js'
import { snapshot } from './facts.js'

// Keep the plan and the version that produced its allocations together.
export async function prepare(reader: Reader, plan: NormalizedPlan, options: Options, old?: Claim) {
  options = forPlan(options, old, plan)
  const ids = unique(plan.steps.map((step) => step.serviceId))
  const catalog = await reader.services(ids)
  ids.forEach((key) => validateService(catalog.get(key), options.maxFlexibleDuration))
  const lines = planIntent(plan, catalog, options)
  const from = Math.min(...lines.map((line) => line.blockedStart))
  const to = Math.max(...lines.map((line) => line.blockedEnd))
  requireThat(to - from <= 93 * 86400000, 'plan_too_long')
  return { options, plan, catalog, lines, from, to }
}

export async function assess(
  reader: Reader,
  prepared: Awaited<ReturnType<typeof prepare>>,
  exclude?: string | Claim,
) {
  const { options, plan, catalog, lines, from, to } = prepared
  const resources = await reader.resources(unique(lines.map((line) => line.resource)))
  const data = await snapshot(reader, resources, from, to, options, exclude)
  const issue = data.evaluate(lines, catalog, plan)
  return {
    reason: issue?.reason,
    policy: issue?.policy,
    now: data.now,
    lines: issue ? [] : lines.map(data.allocate),
  }
}
