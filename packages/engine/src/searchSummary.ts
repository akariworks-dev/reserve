import type { DaySummary } from '@akariworks/reserve-contracts'
import type { Verdict } from './domain/fixedAvailability.js'
import type { searchWork } from './queryWork.js'
import { commonHours, type rangeService, type Snapshot } from './ranges.js'
import type { Interval } from './utilities/slotUtils.js'

type SummaryGroup = {
  keys: string[]
  evaluateSlot: (slot: Interval, date: string, localDates: Map<number, string>) => Verdict
}

// Summary counts distinct starts. Only a mandatory pool can rule out a
// fixed start for all groups. Both sets live for exactly one local day.
export function summarizeDay(
  date: string, snapshot: Snapshot, groups: SummaryGroup[],
  slots: ReturnType<typeof rangeService>['slots'], earliest: number, work: ReturnType<typeof searchWork>,
): DaySummary {
  const starts = new Set<number>()
  const sharedDenials = new Set<number>()
  const covered = new Set<string>()
  const localDates = new Map<number, string>()
  let first = Infinity
  for (const { keys, evaluateSlot } of groups) {
    const ranges = commonHours(snapshot, keys, date)
    if (!ranges.length) continue
    const shift = ranges.length === 1
      ? ranges[0].start.getTime() + '/' + ranges[0].end.getTime()
      : undefined
    if (shift && covered.has(shift)) continue
    let complete = true
    for (const slot of slots(ranges, earliest)) {
      work.candidates++
      const time = slot.start.getTime()
      if (starts.has(time) || sharedDenials.has(time)) continue
      work.evaluations++
      const verdict = evaluateSlot(slot, date, localDates)
      if (verdict === 'shared-capacity-exceeded') sharedDenials.add(time)
      else if (verdict === 'unavailable') complete = false
      else {
        starts.add(time)
        first = Math.min(first, time)
      }
    }
    // A group-specific failure leaves this shift open for other alternatives.
    if (shift && complete) covered.add(shift)
  }
  return { date, slotCount: starts.size, firstAvailableAt: starts.size ? new Date(first).toISOString() : null }
}
