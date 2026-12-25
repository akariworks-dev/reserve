import type { DaySummary } from '@akariworks/reserve-contracts'
import { DAY_MS, MINUTE_MS } from './domain/units.js'
import type { Verdict } from './domain/fixedAvailability.js'
import type { searchWork } from './queryWork.js'
import { commonHours, type rangeService, type Snapshot } from './ranges.js'
import type { Interval } from './utilities/slotUtils.js'

export type DateCheck = Map<number, string> | 'verified-utc'

type SummaryGroup = {
  keys: string[]
  evaluateSlot: (slot: Interval, date: string, localDates: DateCheck) => Verdict
}

// A settled start is either counted or blocked by a mandatory pool.
// Both outcomes skip later alternatives. Only the former increments slotCount.
const minutesPerDay = DAY_MS / MINUTE_MS

export function summarizeDay(
  date: string, snapshot: Snapshot, groups: SummaryGroup[],
  slots: ReturnType<typeof rangeService>['slots'], earliest: number, work: ReturnType<typeof searchWork>,
  denseUtc: boolean,
): DaySummary {
  const midnight = denseUtc ? Date.parse(date) : NaN
  const bits = denseUtc ? new Uint32Array(minutesPerDay / 32) : undefined
  let otherStarts: Set<number> | undefined
  let slotCount = 0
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
      // Index elapsed minutes, never round. Irregular starts and local days
      // with offset changes retain exact epoch keys, including repeated hours.
      const minute = (time - midnight) / MINUTE_MS
      const onGrid = bits && Number.isInteger(minute) && minute >= 0 && minute < minutesPerDay
      const word = minute >>> 5
      const mask = 1 << (minute & 31)
      if (onGrid ? bits[word] & mask : otherStarts?.has(time)) continue
      work.evaluations++
      const verdict = evaluateSlot(slot, date, onGrid ? 'verified-utc' : localDates)
      if (verdict === 'unavailable') {
        complete = false
        continue
      }
      if (onGrid) bits[word] |= mask
      else (otherStarts ??= new Set()).add(time)
      if (verdict === 'available') {
        slotCount++
        first = Math.min(first, time)
      }
    }
    // A group-specific failure leaves this shift open for other alternatives.
    if (shift && complete) covered.add(shift)
  }
  return { date, slotCount, firstAvailableAt: slotCount ? new Date(first).toISOString() : null }
}
