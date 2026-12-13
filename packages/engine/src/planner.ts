import { forPlan, bindPlan } from './definitions.js'
import type { FindPlans, NormalizedStep, PlanOffer } from '@reserve/contracts'
import type { Options, Reader } from './types.js'
import type { PlannedLine } from './plan.js'
import { minutes, requirements, startBounds } from './requirements.js'
import { candidates } from './domain/time.js'
import { snapshot } from './facts.js'
import { planIntent } from './plan.js'
import { commonHours, exclusion, validateRange } from './ranges.js'
import {
  durationFor,
  fields,
  instant,
  required,
  requireThat,
  unique,
  validateService,
} from './rules.js'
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

export async function findPlans(
  reader: Reader,
  options: Options,
  input: FindPlans,
): Promise<PlanOffer[]> {
  const { from, to } = validateRange(input.range)
  const { limit = 10, constraints = {} } = input
  fields(constraints, ['maxTotalDurationMinutes'])
  const maximum = constraints.maxTotalDurationMinutes
  const span = maximum === undefined ? Infinity : minutes(maximum, 1)
  requireThat(Number.isSafeInteger(limit) && limit >= 1 && limit <= 100, 'invalid_limit')

  const earliest = input.notBefore === undefined ? -Infinity : Date.parse(instant(input.notBefore))
  const exclude = await exclusion(reader, options, input.excludeReservationId)
  options = forPlan(options, exclude)
  const { definition } = options
  const requested = input.steps === undefined ? definition?.template : input.steps
  requireThat(requested)
  const steps = requirements(requested)
  if (definition && steps.length !== definition.template.length) return []
  const services = await reader.services(unique(steps.map((s) => s.base.serviceId)))
  const specs = steps.map(({ base, groups, ...dependency }, index) => {
    const service = services.get(base.serviceId)
    validateService(service)
    const duration = durationFor(service, base.durationMinutes, options)
    return {
      ...dependency,
      base,
      service,
      duration,
      groups: groups
        .filter((g) => !definition || definition.accepts(index, base.serviceId, g.resources))
        .map(({ resources }) => ({
          resources,
          keys: required(service, resources),
        })),
    }
  })
  if (specs.some((s) => !s.groups.length)) return []
  const ids = unique(specs.flatMap((s) => s.groups.flatMap((g) => g.keys)))
  requireThat(ids.length <= 132, 'too_many_resources')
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

  // Bound both allocation expansion and unsuccessful combinations. Returning an
  // empty list on exhaustion would misrepresent an incomplete search as sold out.
  let budget = 100_000
  function spend(cost: number) {
    budget -= cost
    requireThat(budget >= 0, 'narrow_range', 413)
  }
  const lists: Candidate[][] = []
  for (const { base, service, duration, groups } of specs) {
    const rows: Candidate[] = []
    for (let date = from; date < to; date = addDaysToDayKey(date, 1)) {
      for (const { resources, keys } of groups) {
        spend(keys.length)
        const ranges = commonHours(data, keys, date)
        for (const { start, end } of candidates(
          ranges,
          service.durationType,
          duration,
          options.timezone,
          options.slotStepMinutes,
        )) {
          spend(keys.length)
          if (start.getTime() < earliest || end.getTime() - start.getTime() > span) continue
          const step = {
            ...base,
            resourceIds: resources,
            startTime: start.toISOString(),
            ...(service.durationType === 'full-day' ? {} : { endTime: end.toISOString() }),
          }
          const lines = planIntent({ steps: [step] }, services, options)
          // A policy may require multiple services. Never run one on a partial plan.
          if (!data.conflict(lines, services))
            rows.push({ step, lines, start: start.getTime(), end: end.getTime() })
        }
      }
    }
    if (!rows.length) return []
    lists.push(rows.sort((a, b) => a.start - b.start))
  }

  const results: PlanOffer[] = []
  const path: Candidate[] = []
  function join(index: number, latestEnd: number) {
    const { first, last } = startBounds(specs[index], path)
    const rows = lists[index]
    for (let i = lowerBound(rows, first); i < rows.length && rows[i].start <= last; i++) {
      const row = rows[i]
      const start = index ? path[0].start : row.start
      if (row.start >= start + span) break
      const end = Math.max(latestEnd, row.end)
      spend(1)
      if (end > start + span || (definition && !definition.fits(index, row.start, row.end, path)))
        continue
      path.push(row)
      const lines = path.flatMap((c) => c.lines)
      spend(lines.length)
      if (index + 1 === specs.length) {
        const plan = { steps: path.map((c) => c.step) }
        if (!data.evaluate(lines, services, plan)) {
          results.push({
            plan: bindPlan(options, structuredClone(plan)),
            startTime: new Date(start).toISOString(),
            endTime: new Date(end).toISOString(),
          })
        }
      } else if (!data.conflict(lines, services)) {
        join(index + 1, end)
      }
      path.pop()
      if (results.length === limit) return
    }
  }
  join(0, -Infinity)
  return results
}
