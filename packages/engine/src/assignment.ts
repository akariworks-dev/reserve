import { requireThat } from '@akariworks/reserve-contracts'
import type { Resource } from './types.js'
import type { loadSnapshot, snapshot } from './facts.js'
import type { prepare } from './planning.js'
import { maxPlannerResources } from './requirements.js'
import {
  combineDayKeyAndTime,
  endOfDayInTimezone,
  getDayKeyInTimezone,
} from './utilities/timezoneUtils.js'

// Resolve only from the current, versioned server graph. A correlation ID in
// the incoming plan is not a trusted step key or a source of alternatives.
export function assignmentFor(
  { options, plan, lines, catalog }: Awaited<ReturnType<typeof prepare>>,
  key?: string,
) {
  if (!key) return
  const { definition, timezone } = options
  requireThat(definition && definition.matches(plan, lines), 'definition_mismatch', 409)
  const index = definition.graph.findIndex(({ base }) => base.id === key)
  const spec = definition.graph[index]
  requireThat(spec?.assignment, 'invalid_assignment')
  const ids = spec.groups.map(({ resources }) => resources[0])
  const total = new Set([...ids, ...lines.map((line) => line.resource)])
  requireThat(total.size <= maxPlannerResources, 'too_many_resources')
  const start = new Date(plan.steps[index].startTime)
  const day = getDayKeyInTimezone(start, timezone)
  const from = combineDayKeyAndTime(day, '00:00', timezone).getTime()
  const to = endOfDayInTimezone(start, timezone).getTime() + 1
  const step = plan.steps[index]
  const line =
    spec.assignment === 'best-fit' && catalog.get(step.serviceId)?.durationType !== 'full-day'
      ? lines.find((l) => l.stepId === step.id)
      : undefined
  // The snapshot includes one local day of load. Outside it we cannot
  // reliably infer the size of both neighboring gaps.
  const slot =
    line && line.blockedStart >= from && line.blockedEnd <= to
      ? {
          day,
          start: start.getTime(),
          end: Date.parse(line.endTime),
          low: line.blockedStart,
          high: line.blockedEnd,
        }
      : undefined
  return { index, ids, strategy: spec.assignment, from, to, slot }
}

export type Assignment = NonNullable<ReturnType<typeof assignmentFor>>

type InternalFacts = Pick<Awaited<ReturnType<typeof loadSnapshot>>, 'internal' | 'day' | 'now'>
type Facts = Pick<Awaited<ReturnType<typeof snapshot>>, 'internal' | 'day' | 'now'>

// Find the two remaining gaps within the current shift. The service must fit
// the shift, but its buffers may extend outside it. Use elapsed milliseconds
// throughout, including on days where the local clock changes.
function fitScore(
  slot: NonNullable<Assignment['slot']>,
  facts: Facts | InternalFacts,
  id: string,
  previous: number,
  next: number,
) {
  const { day, start, end, low, high } = slot
  const hours = facts.day(id, day)
  const shift = hours.windows.find((w) => w.start.valueOf() <= start && end <= w.end.valueOf())
  const left = Math.max(
    previous,
    Math.max(facts.now, shift?.start.valueOf() ?? -Infinity) - (start - low),
  )
  const right = Math.min(next, (shift?.end.valueOf() ?? Infinity) + (high - end))
  const duration = high - low
  const short = (gap: number) => (gap > 0 && gap < duration ? gap : 0)
  return {
    waste: short(low - left) + short(right - high),
    // Bound the preference for packing adjacent work to one appointment.
    bonus: previous === low || next === high ? duration : 0,
  }
}

// Rank only. The caller still evaluates every attempted complete plan under
// the same locks. A partially occupied shared pool has no unique free gap.
export function ranked(assignment: Assignment, facts: Facts, resources: Map<string, Resource>) {
  return rankCandidates(assignment, facts, resources)
}

export function rankCandidates(assignment: Assignment, facts: Facts | InternalFacts, resources: Map<string, Resource>) {
  const { ids, strategy, from, to } = assignment
  const slot =
    assignment.slot && ids.every((id) => resources.get(id)?.quantity === 1)
      ? assignment.slot
      : undefined
  const scores = new Map(
    ids.map((id) => [
      id,
      {
        id,
        load: 0,
        previous: -Infinity,
        next: Infinity,
        waste: 0,
        bonus: 0,
      },
    ]),
  )
  let count = 0
  for (const { resource, blockedStart, blockedEnd, units } of facts.internal) {
    const score = scores.get(resource)
    if (!score) continue
    const duration = Math.min(to, blockedEnd) - Math.max(from, blockedStart)
    if (duration <= 0) continue
    count++
    score.load += duration * units
    if (slot) {
      if (blockedEnd <= slot.low) score.previous = Math.max(score.previous, blockedEnd)
      if (blockedStart >= slot.high) score.next = Math.min(score.next, blockedStart)
    }
  }
  if (strategy === 'round-robin') {
    const cursor = count % ids.length
    return [...ids.slice(cursor), ...ids.slice(0, cursor)]
  }
  const order = [...scores.values()]
  if (slot) {
    for (const score of order) {
      const { id, previous, next } = score
      const { waste, bonus } = fitScore(slot, facts, id, previous, next)
      score.waste = waste
      score.bonus = bonus
    }
  }
  // Favor adjacency when adjusted loads tie, then the server's stable order.
  return order
    .sort((a, b) => a.waste - b.waste || a.load - a.bonus - (b.load - b.bonus) || b.bonus - a.bonus)
    .map((s) => s.id)
}
