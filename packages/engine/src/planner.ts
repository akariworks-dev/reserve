import type { OperationDetails } from './observability.js'
import { plannerWork } from './queryWork.js'
import { forPlan, bindPlan } from './definitions.js'
import type { FindPlans, NormalizedStep, PlanOffer } from '@akariworks/reserve-contracts'
import type { Options, Reader } from './types.js'
import type { PlannedLine } from './plan.js'
import { maxPlannerResources, minutes, requirements, startBounds } from './requirements.js'
import { candidates } from './domain/time.js'
import { selectionDenial } from './policies.js'
import { snapshot } from './facts.js'
import { durationFor, planIntent } from './plan.js'
import { beforeCutoff, commonHours, exclusion, validateRange } from './ranges.js'
import { fields, instant, requireThat } from '@akariworks/reserve-contracts'
import { required, unique, validateService } from './rules.js'
import { addDaysToDayKey, combineDayKeyAndTime } from './utilities/timezoneUtils.js'

type Candidate = { step: NormalizedStep; start: number; end: number; lines: PlannedLine[] }

function lowerBound(rows: Candidate[], start: number) {
  let lo = 0
  let hi = rows.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (rows[mid].start < start) lo = mid + 1
    else hi = mid
  }
  return lo
}

type Slot = { resources: string[]; start: Date; end: Date }

// Backtracking reuses the accepted prefix of each step. Leave the first
// out-of-window slot in the cursor for the next dependency window.
function candidateIndex(source: Iterator<Slot>, evaluate: (slot: Slot) => Candidate | undefined) {
  const rows: Candidate[] = []
  let next: IteratorResult<Slot> | undefined
  return function* between(first: number, last: number) {
    if (first > last) return
    for (let i = lowerBound(rows, first); i < rows.length; i++) {
      if (rows[i].start > last) return
      yield rows[i]
    }
    next ??= source.next()
    while (!next.done && next.value.start.getTime() <= last) {
      const row = evaluate(next.value)
      next = undefined
      if (row) {
        rows.push(row)
        if (row.start >= first) yield row
      }
      next = source.next()
    }
  }
}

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
  const span = maximum === undefined ? Infinity : minutes(maximum, 1)
  requireThat(Number.isSafeInteger(limit) && limit >= 1 && limit <= 100, 'invalid_limit')

  const earliest = input.notBefore === undefined ? -Infinity : Date.parse(instant(input.notBefore))
  const exclude = await exclusion(reader, options, input.excludeReservationId)
  options = forPlan(options, exclude)
  const { definition } = options
  const steps = input.steps === undefined ? definition?.graph : requirements(input.steps)
  requireThat(steps)
  if (definition && steps.length !== definition.graph.length) return []
  const services = await reader.services(unique(steps.map((s) => s.base.serviceId)))
  const specs = steps.map(({ base, groups, ...dependency }, index) => {
    const service = services.get(base.serviceId)
    validateService(service, options.maxFlexibleDuration)
    const duration = durationFor(service, base.durationMinutes, options)
    return {
      ...dependency,
      base,
      service,
      duration,
      groups: (definition && steps !== definition.graph
        ? groups.filter((g) => definition.accepts(index, base.serviceId, g.resources))
        : groups
      ).map(({ resources }) => ({
        resources,
        keys: required(service, resources),
      })),
    }
  })
  if (specs.some((s) => !s.groups.length)) return []
  const ids = unique(specs.flatMap((s) => s.groups.flatMap((g) => g.keys)))
  requireThat(ids.length <= maxPlannerResources, 'too_many_resources')
  const resources = await reader.resources(ids)
  requireThat(
    ids.every((k) => resources.has(k)),
    'unknown_resource',
    404,
  )
  const midnight = (date: string) => combineDayKeyAndTime(date, '00:00', options.timezone).getTime()
  const data = await snapshot(
    reader,
    resources,
    midnight(from) - Math.max(...specs.map((s) => s.service.bufferTimeBefore ?? 0)) * 60000,
    midnight(to) + Math.max(...specs.map((s) => s.service.bufferTimeAfter ?? 0)) * 60000,
    options,
    exclude,
  )

  // Never mutate the graph shared across requests. Filter whole teams, including
  // mandatory pools for catalog checks, before expanding any time grid.
  for (const [index, spec] of specs.entries()) {
    spec.groups = spec.groups.filter(
      ({ resources, keys }) =>
        data.eligibleGroup(spec.service, keys, spec.base.guestCount) &&
        !selectionDenial(options.policies, index, spec.base.serviceId, resources),
    )
    if (!spec.groups.length) return []
  }

  let acceptedStart: number | undefined
  const lists = specs.map(({ base, service, duration, groups }, index) => {
    function* orderedSlots() {
      let pending: Slot[] = []
      for (let date = from; date < to;) {
        if (beforeCutoff(date, options.timezone, earliest)) {
          date = addDaysToDayKey(date, 1)
          continue
        }
        for (const { resources, keys } of groups) {
          spend(keys.length)
          const ranges = commonHours(data, keys, date)
          for (const { start, end } of candidates(
            ranges,
            service.durationType,
            duration,
            options.timezone,
            options.slotStepMinutes,
            earliest,
          )) {
            work.candidates++
            spend(keys.length)
            if (end.getTime() - start.getTime() <= span) pending.push({ resources, start, end })
          }
        }
        date = addDaysToDayKey(date, 1)
        // UTC offsets are smaller than a day. Keep a tail across local dates
        // so even skipped dates cannot reorder instants or equal-time choices.
        const boundary =
          date === to ? Infinity : Date.parse(date) - (options.timezone === 'UTC' ? 0 : 86_400_000)
        pending.sort((a, b) => a.start.getTime() - b.start.getTime())
        let i = 0
        while (i < pending.length && pending[i].start.getTime() < boundary) yield pending[i++]
        pending = pending.slice(i)
      }
    }
    return candidateIndex(orderedSlots(), ({ resources, start, end }) => {
      // The first step is chronological and visited once. Later indexes are
      // reusable and must retain equal-time choices for other start instants.
      if (index === 0 && start.getTime() === acceptedStart) return
      const step = {
        ...base,
        resourceIds: resources,
        startTime: start.toISOString(),
        ...(service.durationType === 'full-day' ? {} : { endTime: end.toISOString() }),
      }
      const lines = planIntent({ steps: [step] }, services, options)
      // Full-plan policies may require multiple services.
      if (data.conflict(lines, services)) return
      return { step, lines, start: start.getTime(), end: end.getTime() }
    })
  })

  const results: PlanOffer[] = []
  const path: Candidate[] = []
  // Return the deepest choice that can still change this result.
  function join(index: number, latestEnd: number): number {
    let hasCandidate = false
    const { first, last } = startBounds(specs[index], path)
    const until = index ? Math.min(last, path[0].start + span - 1) : last
    for (const row of lists[index](first, until)) {
      hasCandidate = true
      work.combinations++
      const start = index ? path[0].start : row.start
      const end = Math.max(latestEnd, row.end)
      spend(1)
      if (end > start + span || (definition && !definition.fits(index, row.start, row.end, path)))
        continue
      path.push(row)
      const lines = path.flatMap((c) => c.lines)
      spend(lines.length)
      if (index + 1 === specs.length) {
        const plan = { steps: path.map((c) => c.step) }
        work.evaluations++
        if (!data.evaluate(lines, services, plan)) {
          if (projection === 'starts') acceptedStart = start
          results.push({
            plan: bindPlan(options, structuredClone(plan)),
            startTime: new Date(start).toISOString(),
            endTime: new Date(end).toISOString(),
          })
        }
      } else if (!data.conflict(lines, services)) {
        const retry = join(index + 1, end)
        if (retry < index) {
          path.pop()
          work.prunedBranches++
          return retry
        }
      }
      path.pop()
      // Unwind only after accepting a complete plan. A veto or conflict must
      // leave all other alternatives at this same instant available.
      if (results.length === limit || (index > 0 && acceptedStart === start)) return index - 1
    }
    // An empty window depends only on its parent and the first start (span).
    // Capacity conflicts, definition checks and policy vetoes depend on the
    // whole path, so they must never trigger this jump.
    return hasCandidate ? index - 1 : specs[index].parent
  }
  join(0, -Infinity)
  if (results.length === limit) work.stop = 'limit'
  return results
}
