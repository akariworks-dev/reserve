import { requireThat } from '@akariworks/reserve-contracts'
import type { Busy } from './types.js'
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
  { options, plan, lines }: Awaited<ReturnType<typeof prepare>>,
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
  return { index, ids, strategy: spec.assignment, from, to }
}

export type Assignment = NonNullable<ReturnType<typeof assignmentFor>>

// Active allocations provide a transaction-local, reversible count. No cursor
// to advance on preview, duplicate delivery, cancelled holds or host rollback.
export function ranked({ ids, strategy, from, to }: Assignment, rows: Busy[]) {
  const load = new Map(ids.map((id) => [id, 0]))
  let count = 0
  for (const { resource, blockedStart, blockedEnd, units } of rows) {
    if (!load.has(resource)) continue
    const duration = Math.min(to, blockedEnd) - Math.max(from, blockedStart)
    if (duration <= 0) continue
    count++
    load.set(resource, load.get(resource)! + duration * units)
  }
  if (strategy === 'round-robin') {
    const cursor = count % ids.length
    return [...ids.slice(cursor), ...ids.slice(0, cursor)]
  }
  // Stable ties follow the offering's preference order.
  return [...ids].sort((a, b) => load.get(a)! - load.get(b)!)
}
