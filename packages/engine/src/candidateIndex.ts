import type { Options } from './types.js'
import { DAY_MS } from './domain/units.js'
import { expandStep, type PlannedLine, type Service, type StepWindow, type TimeWindow } from './plan.js'
import type { plannerWork } from './queryWork.js'
import { beforeCutoff, commonHours, type rangeService, type Snapshot } from './ranges.js'
import type { Dependency } from './requirements.js'
import { slotMerge } from './slotMerge.js'
import type { Interval } from './utilities/slotUtils.js'
import { addDaysToDayKey, getDayKeyInTimezone } from './utilities/timezoneUtils.js'

export type Candidate = StepWindow & { lines: PlannedLine[] }
type StepSpec = ReturnType<typeof rangeService> & Dependency & {
  server?: Dependency
  groups: { resources: string[]; keys: string[] }[]
}

export type CandidateContext = ReturnType<typeof plannerWork> & {
  stepSpecs: StepSpec[]
  offsets: TimeWindow[]
  snapshot: Snapshot
  services: Map<string, Service>
  options: Options
  from: string
  to: string
  cutoff: number
  maxDurationMs: number
}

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

type Slot = Interval & { resources: string[] }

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

export function createCandidateIndexes(
  context: CandidateContext, rootStart: () => number, acceptedStart: () => number | undefined,
) {
  const { stepSpecs, offsets, snapshot, services, from, to, cutoff, maxDurationMs, work, spend } = context
  const { timezone } = context.options
  return stepSpecs.map(({ slots, step: makeStep, groups, service }, index) => {
    function* orderedSlots() {
      // Open once. Root starts are monotone, but an intermediate parent may rewind.
      // Seek only to a bound valid for every subsequent use of this cursor.
      const earliest = index === 0 ? cutoff : rootStart() + offsets[index].start
      const pending = slotMerge()
      for (let date = from; date < to;) {
        if (beforeCutoff(date, timezone, earliest)) {
          date = addDaysToDayKey(date, 1)
          continue
        }
        for (const { resources, keys } of groups) {
          spend(keys.length)
          const ranges = commonHours(snapshot, keys, date)
          const candidates = slots(ranges, earliest).filter(({ start, end }) => {
            work.candidates++
            spend(keys.length)
            return end.getTime() - start.getTime() <= maxDurationMs
          })
          pending.add(candidates, resources)
        }
        date = addDaysToDayKey(date, 1)
        // UTC offsets are smaller than a day. Keep a tail across local dates
        // so even skipped dates cannot reorder instants or equal-time choices.
        const boundary =
          date === to ? Infinity : Date.parse(date) - (timezone === 'UTC' ? 0 : DAY_MS)
        yield* pending.before(boundary)
      }
    }
    function evaluateSlot(slot: Slot) {
      const { resources, start, end } = slot
      // The first step is chronological and visited once. Later indexes are
      // reusable and must retain equal-time choices for other start instants.
      if (index === 0 && start.getTime() === acceptedStart()) return
      const step = makeStep(resources, slot)
      const lines: PlannedLine[] = []
      expandStep(lines, step, service, slot)
      const candidate = {
        step, lines, start: start.getTime(), end: end.getTime(),
        date: getDayKeyInTimezone(start, timezone),
      }
      // Full-plan policies may require multiple services.
      if (!snapshot.conflict(lines, services, [candidate])) return candidate
    }
    if (index > 0) return candidateIndex(orderedSlots(), evaluateSlot)
    // The root never backtracks. Release its slot after all descendants have run.
    return function* root() {
      for (const slot of orderedSlots()) {
        const row = evaluateSlot(slot)
        if (!row) continue
        yield row
      }
    }
  })
}
