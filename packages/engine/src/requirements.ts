import type { CompiledDefinition } from './definitions.js'
import type { NormalizedPlan, PlanRequirement, Search } from '@akariworks/reserve-contracts'
import { fields, id, requireThat } from '@akariworks/reserve-contracts'
import { unique } from './rules.js'

export const maxPlannerResources = 132

type Selection = { alternativeId?: string; resources: string[] }

function members(list: string[], max = 16, ranked = false) {
  requireThat(Array.isArray(list) && list.length > 0 && list.length <= max)
  const ids = unique(list.map(id))
  requireThat(ids.length === list.length, 'duplicate_resource')
  return ranked ? [...list] : ids
}

export function selections(input: Pick<Search, 'resources' | 'alternatives'>): Selection[] {
  const { resources, alternatives } = input
  if (alternatives !== undefined) {
    requireThat(
      resources === undefined &&
        Array.isArray(alternatives) &&
        alternatives.length > 0 &&
        alternatives.length <= 100,
    )
    const groups = alternatives.map((group) => {
      fields(group, ['id', 'resources'])
      return { alternativeId: id(group.id), resources: members(group.resources) }
    })
    requireThat(
      new Set(groups.map((g) => g.alternativeId)).size === groups.length,
      'duplicate_alternative',
    )
    return groups
  }
  fields(resources, ['anyOf', 'allOf'])
  requireThat((resources.anyOf === undefined) !== (resources.allOf === undefined))
  return resources.anyOf !== undefined
    ? members(resources.anyOf, 100, true).map((key) => ({ resources: [key] }))
    : [{ resources: members(resources.allOf) }]
}

export function minutes(value: number, min = 0) {
  requireThat(
    Number.isSafeInteger(value) && value >= min && value <= 90 * 1440,
    'invalid_constraint',
  )
  return value * 60000
}

export function startBounds(
  dependency: { parent: number; parallel: boolean; min: number; max: number },
  previous: readonly { start: number; end: number }[],
) {
  const { parent, parallel, min, max } = dependency
  if (parent < 0) return { first: -Infinity, last: Infinity }
  const prev = previous[parent]
  if (parallel) return { first: prev.start, last: prev.start }
  return { first: prev.end + min, last: prev.end + max }
}

// Only backward references are allowed. A missing dependency means the previous step.
export function requirements(steps: PlanRequirement[]) {
  requireThat(Array.isArray(steps) && steps.length >= 1 && steps.length <= 16)
  const indices = new Map<string, number>()
  let count = 0
  return Array.from(steps, (step, index) => {
    fields(step, [
      'id',
      'serviceId',
      'resources',
      'durationMinutes',
      'guestCount',
      'after',
      'parallelWith',
      'minGapMinutes',
      'maxGapMinutes',
    ])
    const {
      guestCount = 1,
      durationMinutes,
      after,
      parallelWith,
      minGapMinutes,
      maxGapMinutes,
    } = step
    const key = id(step.id)
    requireThat(!indices.has(key), 'duplicate_step')
    requireThat(Number.isSafeInteger(guestCount) && guestCount > 0)
    requireThat(
      parallelWith === undefined ||
        (after === undefined && minGapMinutes === undefined && maxGapMinutes === undefined),
      'invalid_dependency',
    )
    requireThat(
      index > 0 || (minGapMinutes === undefined && maxGapMinutes === undefined),
      'invalid_dependency',
    )
    const ref = parallelWith !== undefined ? parallelWith : after
    const parent = ref === undefined ? index - 1 : indices.get(id(ref))
    requireThat(parent !== undefined, 'invalid_dependency')
    indices.set(key, index)
    const min = minGapMinutes === undefined ? 0 : minutes(minGapMinutes)
    const max = maxGapMinutes === undefined ? Infinity : minutes(maxGapMinutes)
    requireThat(min <= max, 'invalid_constraint')
    const groups = selections({ resources: step.resources })
    count += groups[0].resources.length
    requireThat(count <= 16, 'too_many_resources')
    return {
      parent,
      min,
      max,
      parallel: parallelWith !== undefined,
      groups,
      base: {
        id: key,
        serviceId: id(step.serviceId),
        guestCount,
        ...(durationMinutes === undefined ? {} : { durationMinutes }),
      },
    }
  })
}

export function matchesSteps(
  definition: Pick<CompiledDefinition, 'graph' | 'accepts' | 'fits'>,
  plan: NormalizedPlan,
  times: readonly { start: number; end: number }[],
): boolean {
  return plan.steps.length === definition.graph.length && times.length === plan.steps.length &&
    plan.steps.every((step, i) =>
      definition.accepts(i, step.serviceId, step.resourceIds) &&
      definition.fits(i, times[i].start, times[i].end, times),
    )
}
