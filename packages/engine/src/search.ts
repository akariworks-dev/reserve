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
import { beforeCutoff, commonHours, exclusion, validateRange } from './ranges.js'
import { selections } from './requirements.js'
import { candidates } from './domain/time.js'
import {
  addDaysToDayKey,
  combineDayKeyAndTime,
  getDayKeyInTimezone,
} from './utilities/timezoneUtils.js'
import { id, instant, requireThat, normalizePlan } from '@akariworks/reserve-contracts'
import { required, unique, validateService } from './rules.js'
import { durationFor, planIntent } from './plan.js'
import { snapshot } from './facts.js'
import { assess, prepare } from './planning.js'

type Slot = { start: Date; end: Date }

async function load(reader: Reader, options: Options, input: Search, choices: string[]) {
  const serviceId = id(input.serviceId)
  const exclude = await exclusion(reader, options, input.excludeReservationId)
  const services = await reader.services([serviceId])
  const service = services.get(serviceId)
  validateService(service, options.maxFlexibleDuration)
  const duration = durationFor(service, input.durationMinutes, options)
  const ids = required(service, choices)
  const catalog = await reader.resources(ids)
  requireThat(
    ids.every((key) => catalog.has(key)),
    'unknown_resource',
    404,
  )
  return { exclude, services, service, catalog, duration }
}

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
  const earliest = input.notBefore === undefined ? -Infinity : Date.parse(instant(input.notBefore))
  const { services, service, catalog, duration, exclude } = await load(
    reader,
    options,
    input,
    choices,
  )
  options = forPlan(options, exclude)
  const midnight = (day: string) => combineDayKeyAndTime(day, '00:00', options.timezone).getTime()
  const data = await snapshot(
    reader,
    catalog,
    midnight(from) - (service.bufferTimeBefore ?? 0) * 60000,
    midnight(to) + (service.bufferTimeAfter ?? 0) * 60000,
    options,
    exclude,
  )
  // A fixed search changes only the instants, never the resources or units.
  // Build its template lazily, so groups without candidates do no planning.
  const selectionsByGroup = groups.map((selection) => {
    function planSlot({ start, end }: Slot) {
      return bindPlan(options, {
        steps: [
          {
            id: 'visit',
            serviceId,
            resourceIds: [...selection.resources],
            guestCount,
            startTime: start.toISOString(),
            ...(service.durationType === 'full-day' ? {} : { endTime: end.toISOString() }),
            ...(durationMinutes === undefined ? {} : { durationMinutes }),
          },
        ],
      })
    }
    let accepts: ((slot: Slot) => boolean) | undefined
    function available(slot: Slot, sameDay: boolean) {
      if (data.checkMove || service.durationType !== 'fixed' || !sameDay) {
        const plan = planSlot(slot)
        return !data.evaluate(planIntent(plan, services, options), services, plan)
      }
      if (!accepts) {
        const plan = planSlot(slot)
        accepts = data.prepareFixed(planIntent(plan, services, options), service, plan.steps[0])
      }
      return accepts(slot)
    }
    return { selection, keys: required(service, selection.resources), available, planSlot }
  })
  const result: (Offer | DaySummary | { date: string })[] = []
  const found = new Set()
  for (let date = from; date < to; date = addDaysToDayKey(date, 1)) {
    if (beforeCutoff(date, options.timezone, earliest)) {
      if (projection === 'summary') result.push({ date, slotCount: 0, firstAvailableAt: null })
      continue
    }
    const offers: Offer[] = []
    const starts = new Set<number>()
    // Summary counts distinct starts. Once every grid point in a shift was
    // accepted, an identical shift on another resource cannot add a start.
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
      for (const slot of candidates(
        ranges,
        service.durationType,
        duration,
        options.timezone,
        options.slotStepMinutes,
        earliest,
      )) {
        work.candidates++
        const time = slot.start.getTime()
        if (projection === 'first' && time >= first) break
        if (starts.has(time)) continue
        // A missing local date or a midnight gap can resolve to an adjacent
        // day. Use the full evaluator in that case, just as an exact check does.
        if (service.durationType === 'fixed' && !localDates.has(time)) {
          localDates.set(time, getDayKeyInTimezone(slot.start, options.timezone))
        }
        work.evaluations++
        if (!available(slot, localDates.get(time) === date)) {
          complete = false
          continue
        }
        if (projection === 'first') first = time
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
        found.add(selection)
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
    if (projection !== 'days') offers.sort((a, b) => a.startTime.localeCompare(b.startTime))
    if (projection === 'first' && offers.length) {
      work.stop = 'limit'
      return [offers[0]]
    }
    for (const offer of offers) result.push(offer)
    if (projection === 'resources' && found.size === groups.length) break
  }
  return result
}
