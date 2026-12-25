import type { FindPlans, PlanOffer } from '@akariworks/reserve-contracts'
import { fields, instant, requireThat } from '@akariworks/reserve-contracts'
import { forPlan } from './definitions.js'
import type { OperationDetails } from './observability.js'
import { joinPlans } from './planJoin.js'
import { planningOffsets } from './planningWindows.js'
import { plannerWork } from './queryWork.js'
import {
  eligibleSelection, exclusion, rangeCutoff, rangeResources, rangeService, rangeSnapshot, validateRange,
} from './ranges.js'
import { maxPlannerResources, minutes, requirements } from './requirements.js'
import { required, unique } from './rules.js'
import type { Options, Reader } from './types.js'

export async function findPlans(
  reader: Reader,
  options: Options,
  input: FindPlans,
  details?: OperationDetails,
): Promise<PlanOffer[]> {
  const { work, spend } = plannerWork(details)
  const { from, to } = validateRange(input.range)
  const { limit = 10, constraints = {}, projection = 'plans' } = input
  requireThat(projection === 'plans' || projection === 'starts', 'invalid_projection')
  fields(constraints, ['maxTotalDurationMinutes'])
  const maximum = constraints.maxTotalDurationMinutes
  const requestedSpan = maximum === undefined ? Infinity : minutes(maximum, 1)
  requireThat(Number.isSafeInteger(limit) && limit >= 1 && limit <= 100, 'invalid_limit')

  const notBefore = input.notBefore === undefined ? -Infinity : Date.parse(instant(input.notBefore))
  const exclude = await exclusion(reader, options, input.excludeReservationId)
  options = forPlan(options, exclude)
  const { definition } = options
  const maxDurationMs = Math.min(requestedSpan, definition?.span ?? Infinity)
  const steps = input.steps === undefined ? definition?.graph : requirements(input.steps)
  requireThat(steps)
  if (definition && steps.length !== definition.graph.length) return []
  const server = definition && steps !== definition.graph ? definition : undefined
  const services = await reader.services(unique(steps.map((s) => s.base.serviceId)))
  const stepSpecs = steps.map(({ base, groups, ...dependency }, index) => {
    const range = rangeService(services.get(base.serviceId), base, options)
    return {
      ...dependency,
      server: server?.graph[index],
      base,
      ...range,
      groups: (server
        ? groups.filter((g) => server.accepts(index, base.serviceId, g.resources))
        : groups
      ).map(({ resources }) => ({
        resources,
        keys: required(range.service, resources),
      })),
    }
  })
  if (stepSpecs.some((s) => !s.groups.length)) return []
  const allKeys = stepSpecs.values().flatMap(s => s.groups.values().flatMap(g => g.keys))
  const ids = [...new Set(allKeys)].sort()
  requireThat(ids.length <= maxPlannerResources, 'too_many_resources')
  const resources = await rangeResources(reader, ids)
  const snapshot = await rangeSnapshot(
    reader, options, { from, to }, resources, stepSpecs.map((s) => s.service), exclude,
  )

  // Never mutate the graph shared across requests. Filter whole teams, including
  // mandatory pools for catalog checks, before expanding any time grid.
  for (const [index, spec] of stepSpecs.entries()) {
    spec.groups = spec.groups.filter(
      ({ resources, keys }) =>
        eligibleSelection(snapshot, options, index, spec.service, spec.base.guestCount, keys, resources),
    )
    if (!spec.groups.length) return []
  }

  const offsets = planningOffsets(stepSpecs, maxDurationMs)
  if (!offsets) return []
  return joinPlans({
    stepSpecs, offsets, snapshot, services, options, maxDurationMs, from, to,
    cutoff: rangeCutoff(snapshot, options, notBefore), work, spend,
  }, limit, projection)
}
