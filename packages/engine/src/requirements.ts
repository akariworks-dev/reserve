import { DAY_MS, MINUTE_MS } from './domain/units.js'
import { isValidDayKey } from './utilities/timezoneUtils.js'
import type { CompiledDefinition } from './definitions.js'
import type { NormalizedPlan, PlanRequirement, Search, Selection } from '@akariworks/reserve-contracts'
import { fields, id, instant, requireThat } from '@akariworks/reserve-contracts'
import type { TimeWindow } from './plan.js'

const MAX_SEARCH_DAYS = 90
export const maxConstraintMinutes = MAX_SEARCH_DAYS * 1440
const MAX_PLAN_STEPS = 16
export const maxPlannerResources = 132

export function notBeforeMs(value?: string) {
  return value === undefined ? -Infinity : Date.parse(instant(value))
}

export function validateRange(range: Search['range']) {
  fields(range, ['from', 'to'])
  const { from, to } = range
  requireThat(
    [from, to].every((d) => typeof d === 'string' && isValidDayKey(d)) &&
      from < to &&
      Date.parse(to) - Date.parse(from) <= MAX_SEARCH_DAYS * DAY_MS,
    'invalid_range',
  )
  return { from, to }
}

function members(list: string[], max: number) {
  requireThat(Array.isArray(list) && list.length > 0 && list.length <= max)
  const ids = Array.from(list, id)
  requireThat(new Set(ids).size === ids.length, 'duplicate_resource')
  return ids
}

type Group = { alternativeId?: string; resources: string[] }

function groupsFor(resources: Selection): Group[] {
  fields(resources, ['anyOf', 'allOf'])
  requireThat((resources.anyOf === undefined) !== (resources.allOf === undefined))
  // anyOf ranks individual choices. allOf identifies one unordered team.
  return resources.anyOf !== undefined
    ? members(resources.anyOf, 100).map((key) => ({ resources: [key] }))
    : [{ resources: members(resources.allOf, 16).sort() }]
}

function searchGroups({ resources, alternatives }: Search): Group[] {
  if (alternatives === undefined) return groupsFor(resources)
  requireThat(resources === undefined && Array.isArray(alternatives))
  requireThat(alternatives.length > 0 && alternatives.length <= 100)
  const groups = Array.from(alternatives, (group) => {
    fields(group, ['id', 'resources'])
    return { alternativeId: id(group.id), resources: members(group.resources, 16).sort() }
  })
  requireThat(new Set(groups.map((g) => g.alternativeId)).size === groups.length, 'duplicate_alternative')
  return groups
}

export function selections(input: Search) {
  const groups = searchGroups(input)
  const choices = [...new Set(groups.flatMap((group) => group.resources))]
  requireThat(choices.length <= 100)
  return { groups, choices }
}

function minutes(value: number, min = 0) {
  requireThat(
    Number.isSafeInteger(value) && value >= min && value <= maxConstraintMinutes,
    'invalid_constraint',
  )
  return value * MINUTE_MS
}

export function maximumSpan(minutesRequested?: number) {
  return minutesRequested === undefined ? Infinity : minutes(minutesRequested, 1)
}

export type Dependency = { parent: number; parallel: boolean; min: number; max: number }
// Both endpoints are inclusive, unlike occupancy intervals.
export type StartBounds = { first: number; last: number }

export function startBounds(dependency: Dependency, previous: readonly TimeWindow[]): StartBounds {
  const { parent, parallel, min, max } = dependency
  if (parent < 0) return { first: -Infinity, last: Infinity }
  const prev = previous[parent]
  if (parallel) return { first: prev.start, last: prev.start }
  return { first: prev.end + min, last: prev.end + max }
}

// Only backward references are allowed. A missing dependency means the previous step.
export function requirements(steps: PlanRequirement[]) {
  requireThat(Array.isArray(steps) && steps.length >= 1 && steps.length <= MAX_PLAN_STEPS)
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
      resources,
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
    const groups = groupsFor(resources)
    count += resources.allOf?.length ?? 1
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
  times: readonly TimeWindow[],
): boolean {
  return plan.steps.length === definition.graph.length && times.length === plan.steps.length &&
    plan.steps.every((step, i) =>
      definition.accepts(i, step.serviceId, step.resourceIds) &&
      definition.fits(i, times[i].start, times[i].end, times),
    )
}
