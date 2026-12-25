import type { Interval } from './utilities/slotUtils.js'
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
import { addDaysToDayKey, getDayKeyInTimezone } from './utilities/timezoneUtils.js'
import { id, instant, requireThat, normalizePlan } from '@akariworks/reserve-contracts'
import { required, unique } from './rules.js'
import { planIntent } from './plan.js'
import { assess, prepare } from './planning.js'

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
  const { service, slots, step } = rangeService(services.get(serviceId), base, options)
  const catalog = await rangeResources(reader, required(service, choices))
  options = forPlan(options, exclude)
  const data = await rangeSnapshot(reader, options, { from, to }, catalog, [service], exclude)
  const earliest = rangeCutoff(data, options, notBefore)
  // Only fixed alternatives share the same duration, buffers and demand on
  // a mandatory resource. Individual capacity and policy vetoes stay local.
  const sharedDenials = projection === 'summary' && service.durationType === 'fixed' &&
    groups.length > 1 && service.requiredResources.length ? new Set<number>() : undefined
  const selectionsByGroup = []
  for (const selection of groups) {
    const keys = required(service, selection.resources)
    if (!eligibleSelection(data, options, 0, service, guestCount, keys, selection.resources)) continue
    function planSlot(slot: Interval) {
      return bindPlan(options, { steps: [step([...selection.resources], slot)] })
    }
    let accepts: ((slot: Interval) => boolean) | undefined
    function available(slot: Interval, sameDay: boolean) {
      if (service.durationType !== 'fixed' || !sameDay) {
        const plan = planSlot(slot)
        return !data.evaluate(planIntent(plan, services, options), services, plan)
      }
      if (!accepts) {
        const plan = planSlot(slot)
        accepts = data.prepareFixed(planIntent(plan, services, options), service, plan.steps[0], sharedDenials)
      }
      return accepts(slot)
    }
    selectionsByGroup.push({ selection, keys, available, planSlot })
  }
  const result: (Offer | DaySummary | { date: string })[] = []
  const found = new Set()
  for (let date = from; date < to; date = addDaysToDayKey(date, 1)) {
    if (beforeCutoff(date, options.timezone, earliest)) {
      if (projection === 'summary') result.push({ date, slotCount: 0, firstAvailableAt: null })
      continue
    }
    const offers: Offer[] = []
    const starts = new Set<number>()
    // An identical shift adds nothing once every start was accepted
    // or ruled out by shared capacity.
    sharedDenials?.clear()
    const covered = new Set<string>()
    let first = Infinity
    const localDates = new Map<number, string>()
    for (const { selection, keys, available, planSlot } of selectionsByGroup) {
      if (projection === 'first' && first <= earliest) break
      if (projection === 'resources' && found.has(selection)) continue
      const ranges = commonHours(data, keys, date)
      // A schedule-free pool adds no constraints. A completely unscheduled
      // resource has no advertised hours.
      if (!ranges.length || (projection === 'first' && ranges[0].start.getTime() >= first)) continue
      const shift =
        projection === 'summary' && ranges.length === 1
          ? ranges[0].start.getTime() + '/' + ranges[0].end.getTime()
          : undefined
      if (shift && covered.has(shift)) continue
      let complete = true
      for (const slot of slots(ranges, earliest)) {
        work.candidates++
        const time = slot.start.getTime()
        if (projection === 'first' && time >= first) break
        if (projection === 'summary' && (starts.has(time) || sharedDenials?.has(time))) continue
        // A missing local date or a midnight gap can resolve to an adjacent
        // day. Use the full evaluator in that case, just as an exact check does.
        if (service.durationType === 'fixed' && !localDates.has(time)) {
          localDates.set(time, getDayKeyInTimezone(slot.start, options.timezone))
        }
        work.evaluations++
        if (!available(slot, localDates.get(time) === date)) {
          if (!sharedDenials?.has(time)) complete = false
          continue
        }
        if (projection === 'first') {
          first = time
          offers.length = 0
        }
        if (projection === 'summary') {
          starts.add(time)
          first = Math.min(first, time)
          continue
        }
        if (projection === 'days') {
          result.push({ date })
          break
        }
        offers.push({
          date,
          ...selection,
          plan: planSlot(slot),
          startTime: slot.start.toISOString(),
          endTime: slot.end.toISOString(),
        })
        if (projection === 'resources') found.add(selection)
        if (projection !== 'slots') break
        if (result.length + offers.length > 50000) {
          work.stop = 'output_limit'
          requireThat(false, 'narrow_range', 413)
        }
      }
      if (shift && complete) covered.add(shift)
      if (projection === 'days' && result.at(-1)?.date === date) break
    }
    if (projection === 'summary') {
      result.push({
        date,
        slotCount: starts.size,
        firstAvailableAt: starts.size ? new Date(first).toISOString() : null,
      })
      continue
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
