import { capacitySeek } from './seek.js'
import { intervalSummary } from './intervalSummary.js'
import { DAY_MS, MINUTE_MS } from './domain/units.js'
import { slotStep } from './domain/time.js'
import { summarizeDay, type DateCheck } from './searchSummary.js'
import type { Verdict } from './domain/fixedAvailability.js'
import { searchWork } from './queryWork.js'
import type { OperationDetails } from './observability.js'
import { forPlan, bindPlan } from './definitions.js'
import type { Reader, Options } from './types.js'
import type {
  Check,
  CheckResult,
  Decision,
  Evaluate,
  Search,
  SearchResult,
  Offer,
  DaySummary,
} from '@akariworks/reserve-contracts'
import {
  beforeCutoff, commonHours, eligibleSelection, exclusion, rangeCutoff, rangeResources,
  rangeService, rangeSnapshot, validateRange,
} from './ranges.js'
import { selections } from './requirements.js'
import { addDaysToDayKey, localDayKey } from './utilities/timezoneUtils.js'
import { id, instant, requireThat, normalizePlan } from '@akariworks/reserve-contracts'
import { required, unique } from './rules.js'
import { planIntent, type TimeWindow } from './plan.js'
import { assess, prepare } from './planning.js'

const MAX_SEARCH_OFFERS = 50_000

async function exact(
  reader: Reader,
  options: Options,
  input: Evaluate,
  details?: OperationDetails,
) {
  const plan = normalizePlan(input.plan)
  const exclude = await exclusion(reader, options, input.excludeReservationId)
  const prepared = await prepare(reader, plan, options, exclude)
  const result = await assess(reader, prepared, exclude)
  if (details) {
    details.reason = result.reason
    details.policy = result.policy
  }
  return result
}

export async function evaluate(
  reader: Reader,
  options: Options,
  input: Evaluate,
  details?: OperationDetails,
): Promise<Decision> {
  const { reason } = await exact(reader, options, input, details)
  return reason ? { available: false, reason } : { available: true }
}

// Single-interval convenience method, sharing the full plan path.
export async function check(
  reader: Reader,
  options: Options,
  input: Check,
  details?: OperationDetails,
): Promise<CheckResult> {
  const { excludeReservationId, ...step } = input
  const { reason, lines } = await exact(
    reader,
    options,
    {
      excludeReservationId,
      plan: { steps: [{ ...step, id: 'visit' }] },
    },
    details,
  )
  if (reason) return { available: false, reason }
  return { available: true, startTime: lines[0].startTime, endTime: lines[0].endTime }
}

// A skipped date or midnight gap may resolve to an adjacent local day.
function matchesDay(date: string, timezone: string): DateCheck {
  if (timezone === 'UTC') {
    const midnight = Date.parse(date)
    return time => time >= midnight && time < midnight + DAY_MS
  }
  const dates = new Map<number, string>()
  const resolve = (start: number) => localDayKey(start, timezone)
  return time => dates.getOrInsertComputed(time, resolve) === date
}

export async function search<T extends Search>(
  reader: Reader,
  options: Options,
  input: T,
  details?: OperationDetails,
): Promise<SearchResult<T>>
export async function search(
  reader: Reader,
  options: Options,
  input: Search,
  details?: OperationDetails,
) {
  const work = searchWork(details)
  const { serviceId, range, projection = 'slots', guestCount = 1, durationMinutes } = input
  const { from, to } = validateRange(range)
  requireThat(['slots', 'days', 'first', 'resources', 'summary'].includes(projection))
  requireThat(Number.isSafeInteger(guestCount) && guestCount > 0)
  const groups = selections(input)
  const choices = unique(groups.flatMap((g) => g.resources))
  requireThat(choices.length <= 100)
  const notBefore = input.notBefore === undefined ? -Infinity : Date.parse(instant(input.notBefore))
  id(serviceId)
  const exclude = await exclusion(reader, options, input.excludeReservationId)
  const services = await reader.services([serviceId])
  const base = { id: 'visit', serviceId, guestCount, ...(durationMinutes === undefined ? {} : { durationMinutes }) }
  const { service, slots, step, minimumDurationMs } = rangeService(services.get(serviceId), base, options)
  const catalog = await rangeResources(reader, required(service, choices))
  options = forPlan(options, exclude)
  const snapshot = await rangeSnapshot(reader, options, { from, to }, catalog, [service], exclude)
  const earliest = rangeCutoff(snapshot, options, notBefore)
  const preferShared = projection === 'summary' && service.durationType === 'fixed' &&
    groups.length > 1 && service.requiredResources.length > 0
  const gridMinutes = slotStep(durationMinutes ?? service.duration, options.slotStepMinutes)
  const grid = projection === 'summary' && service.durationType === 'fixed' && gridMinutes <= 30
    ? {
        service, guests: guestCount, duration: minimumDurationMs,
        step: gridMinutes * MINUTE_MS, timezone: options.timezone,
      }
    : undefined
  const seek = projection !== 'slots' && projection !== 'summary' && service.durationType === 'fixed' &&
    snapshot.hasOccupancy && snapshot.overloads
    ? capacitySeek(snapshot.overloads, service, guestCount, minimumDurationMs, gridMinutes * MINUTE_MS)
    : undefined
  const selectionsByGroup = []
  for (const selection of groups) {
    const keys = required(service, selection.resources)
    if (!eligibleSelection(snapshot, options, 0, service, guestCount, keys, selection.resources)) continue
    function planSlot(slot: TimeWindow) {
      return bindPlan(options, { steps: [step([...selection.resources], slot)] })
    }
    let fixed: ((slot: TimeWindow) => Verdict) | undefined
    function evaluateSlot(slot: TimeWindow, sameDay: DateCheck): Verdict {
      if (service.durationType !== 'fixed' || !sameDay(slot.start)) {
        const plan = planSlot(slot)
        return snapshot.evaluate(planIntent(plan, services, options), services, plan) ? 'unavailable' : 'available'
      }
      if (!fixed) {
        const plan = planSlot(slot)
        fixed = snapshot.prepareFixed(planIntent(plan, services, options), service, plan.steps[0], preferShared)
      }
      return fixed(slot)
    }
    const seekSlot = seek?.(keys)
    selectionsByGroup.push({ selection, keys, evaluateSlot, planSlot, seekSlot })
  }
  const result: (Offer | DaySummary | { date: string })[] = []
  const found = new Set()
  for (let date = from; date < to; date = addDaysToDayKey(date, 1)) {
    if (beforeCutoff(date, options.timezone, earliest)) {
      if (projection === 'summary') result.push({ date, slotCount: 0, firstAvailableAt: null })
      continue
    }
    if (projection === 'summary') {
      const summary = grid ? intervalSummary(date, snapshot, selectionsByGroup, earliest, grid) : undefined
      result.push(summary ?? summarizeDay(
        date, snapshot, selectionsByGroup, slots, earliest, work,
        !!grid && gridMinutes <= 5 && options.timezone === 'UTC', matchesDay(date, options.timezone),
      ))
      continue
    }
    const sameDay = matchesDay(date, options.timezone)
    const offers: Offer[] = []
    let first = Infinity
    for (const { selection, keys, evaluateSlot, planSlot, seekSlot } of selectionsByGroup) {
      if (projection === 'first' && first <= earliest) break
      if (projection === 'resources' && found.has(selection)) continue
      const ranges = commonHours(snapshot, keys, date)
      // A schedule-free pool adds no constraints. A completely unscheduled
      // resource has no advertised hours.
      if (!ranges.length || (projection === 'first' && ranges[0].start >= first)) continue
      for (const slot of slots(ranges, earliest, seekSlot)) {
        work.candidates++
        const time = slot.start
        if (projection === 'first' && time >= first) break
        work.evaluations++
        if (evaluateSlot(slot, sameDay) !== 'available') continue
        if (projection === 'first') {
          first = time
          offers.length = 0
        }
        if (projection === 'days') {
          result.push({ date })
          break
        }
        const plan = planSlot(slot)
        const { startTime, endTime } = plan.steps[0]
        offers.push({
          date,
          ...selection,
          plan, startTime, endTime: endTime ?? new Date(slot.end).toISOString(),
        })
        if (projection === 'resources') found.add(selection)
        if (projection !== 'slots') break
        if (result.length + offers.length > MAX_SEARCH_OFFERS) {
          work.stop = 'output_limit'
          requireThat(false, 'narrow_range', 413)
        }
      }
      if (projection === 'days' && result.at(-1)?.date === date) break
    }
    if (projection === 'first' && offers.length) {
      work.stop = 'limit'
      return offers
    }
    if (offers.length > 1) offers.sort((a, b) => a.startTime.localeCompare(b.startTime))
    for (const offer of offers) result.push(offer)
    if (projection === 'resources' && found.size === selectionsByGroup.length) break
  }
  return result
}
