import type { Options } from './types.js'
import { capacitySeek } from './seek.js'
import type { StepOffset } from './planningWindows.js'
import { DAY_MS } from './domain/units.js'
import { expandStep, type PlannedLine, type Service, type StepWindow, type TimeWindow } from './plan.js'
import type { plannerWork } from './queryWork.js'
import { beforeCutoff, commonHours, type rangeService, type Snapshot } from './ranges.js'
import type { Dependency } from './requirements.js'
import { slotMerge } from './slotMerge.js'
import { addDaysToDayKey, localDayKey, utcDayKey } from './utilities/timezoneUtils.js'

export type Candidate = StepWindow & { lines: PlannedLine[] }
type StepSpec = ReturnType<typeof rangeService> & Dependency & {
  base: { guestCount: number }
  server?: Dependency
  groups: { resources: string[]; keys: string[] }[]
}

export type CandidateContext = ReturnType<typeof plannerWork> & {
  stepSpecs: StepSpec[]
  offsets: StepOffset[]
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

type Slot = TimeWindow & { resources: string[] }

// Backtracking reuses the accepted prefix of each step. Leave the first
// out-of-window slot in the cursor for the next dependency window.
function candidateIndex(
  source: Iterator<Slot>, evaluate: (slot: Slot) => Candidate | undefined,
  work: CandidateContext['work'], advanceRoot?: (advance: number) => void,
) {
  const rows: Candidate[] = []
  const monotone = advanceRoot !== undefined
  let next: IteratorResult<Slot> | undefined
  return function* between(first: number, last: number) {
    if (first > last) return
    let offset = lowerBound(rows, first)
    // Only the second step of a fixed root has a monotone lower bound.
    // Move at most as many rows as we discard, and never drop tied starts.
    if (monotone && offset >= 256 && offset * 2 >= rows.length) {
      rows.splice(0, offset)
      offset = 0
    }
    for (let i = offset; i < rows.length; i++) {
      if (rows[i].start > last) return
      yield rows[i]
    }
    next ??= source.next()
    while (!next.done && next.value.start <= last) {
      const row = evaluate(next.value)
      next = undefined
      if (row && (!monotone || row.start >= first)) {
        rows.push(row)
        work.maxIndexRows = Math.max(work.maxIndexRows ?? 0, rows.length)
        if (row.start >= first) yield row
      }
      next = source.next()
    }
    // A conflict or policy veto on a complete plan never proves this window
    // empty. Only advance if no independent candidate was available.
    if (advanceRoot && (!rows.length || rows[rows.length - 1].start < first)) {
      advanceRoot(next.done ? Infinity : next.value.start - last)
    }
  }
}

export function createCandidateIndexes(
  context: CandidateContext, rootStart: () => number, acceptedStart: () => number | undefined,
) {
  const { stepSpecs, offsets, snapshot, services, from, to, cutoff, maxDurationMs, work, spend } = context
  const { timezone } = context.options
  let resumeRoot = -Infinity
  function advanceRoot(delta: number) {
    resumeRoot = rootStart() + delta
  }
  return stepSpecs.map((spec, index) => {
    const { slots, step: makeStep, groups, service, base } = spec
    const seek = capacitySeek(snapshot, spec, base.guestCount, work)
    function* orderedSlots() {
      // Open once. Root starts are monotone, but an intermediate parent may rewind.
      // Seek only to a bound valid for every subsequent use of this cursor.
      const initial = index === 0 ? cutoff : rootStart() + offsets[index].start
      const minimum = index === 0 ? () => resumeRoot : undefined
      const pending = slotMerge(({ start, end }, cost) => {
        work.candidates++
        spend(cost)
        return end - start <= maxDurationMs
      }, minimum)
      for (let date = from; date < to;) {
        const earliest = minimum ? Math.max(initial, minimum()) : initial
        if (beforeCutoff(date, timezone, earliest)) {
          date = addDaysToDayKey(date, 1)
          continue
        }
        for (const { resources, keys } of groups) {
          spend(keys.length)
          const ranges = commonHours(snapshot, keys, date)
          pending.add(slots(ranges, earliest, seek?.(keys)), resources, keys.length)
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
      if (index === 0 && start === acceptedStart()) return
      const step = makeStep(resources, slot)
      const lines: PlannedLine[] = []
      expandStep(lines, step, service, slot)
      const candidate = {
        step, lines, start, end,
        date: timezone === 'UTC' ? utcDayKey(step.startTime) : localDayKey(start, timezone),
      }
      // Full-plan policies may require multiple services.
      if (!snapshot.conflict(lines, services, [candidate])) return candidate
    }
    if (index > 0) {
      // Only step two depends exclusively on the root by construction. Its
      // bounds move by the same delta as a fixed-duration root.
      const canAdvance = index === 1 && stepSpecs[0].service.durationType === 'fixed'
      return candidateIndex(orderedSlots(), evaluateSlot, work, canAdvance ? advanceRoot : undefined)
    }
    // The root never backtracks. Release its slot after all descendants have run.
    return function* root() {
      for (const slot of orderedSlots()) {
        const row = evaluateSlot(slot)
        if (!row) continue
        yield row
        if (resumeRoot === Infinity) return
      }
    }
  })
}
