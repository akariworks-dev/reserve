import { requireTransition } from './dist/lifecycle.js'
import { candidates } from './dist/domain/time.js'
import { intersectIntervals } from './dist/utilities/slotUtils.js'
import { addDaysToDayKey, combineDayKeyAndTime, getDayKeyInTimezone, isValidDayKey } from './dist/utilities/timezoneUtils.js'
import { durationFor, fields, id, instant, normalize, plan, required, requireThat, snapshot, unique, validateService } from './rules.js'

const common = ['serviceId', 'guestCount', 'durationMinutes', 'excludeReservationId']

async function exclusion(reader, options, value) {
  if (value === undefined) return
  const claim = await reader.claim(id(value))
  requireThat(claim?.actor === options.actor && ['pending', 'confirmed'].includes(claim.status),
    'not_found', 404)
  requireTransition(claim, 'reschedule', options.clock(), options)
  return value
}

function members(list, max = 16, ranked = false) {
  requireThat(Array.isArray(list) && list.length > 0 && list.length <= max)
  const ids = unique(list.map(id))
  requireThat(ids.length === list.length, 'duplicate_resource')
  return ranked ? [...list] : ids
}

function selections(input) {
  const { resources, alternatives } = input
  if (alternatives !== undefined) {
    requireThat(resources === undefined && Array.isArray(alternatives) &&
      alternatives.length > 0 && alternatives.length <= 100)
    const groups = alternatives.map(group => {
      fields(group, ['id', 'resources'])
      return { alternativeId: id(group.id), resources: members(group.resources) }
    })
    requireThat(new Set(groups.map(g => g.alternativeId)).size === groups.length, 'duplicate_alternative')
    return groups
  }
  fields(resources, ['anyOf', 'allOf'])
  requireThat((resources.anyOf === undefined) !== (resources.allOf === undefined))
  return resources.anyOf !== undefined
    ? members(resources.anyOf, 100, true).map(key => ({ resources: [key] }))
    : [{ resources: members(resources.allOf) }]
}

async function load(reader, options, input, choices) {
  const serviceId = id(input.serviceId)
  const exclude = await exclusion(reader, options, input.excludeReservationId)
  const services = await reader.services([serviceId])
  const service = services.get(serviceId)
  validateService(service)
  const duration = durationFor(service, input.durationMinutes, options)
  const ids = required(service, choices)
  const catalog = await reader.resources(ids)
  requireThat(ids.every(key => catalog.has(key)), 'unknown_resource', 404)
  return { exclude, services, service, catalog, duration }
}

// Check exactly one proposed interval with the same planner as a write.
// This never chooses a substitute time and never authorizes a later write.
export async function check(reader, options, input) {
  fields(input, [...common, 'resourceIds', 'startTime', 'endTime'])
  const choices = members(input.resourceIds)
  const stages = normalize(choices.map(resource => ({
    service: input.serviceId, resource, guestCount: input.guestCount, durationMinutes: input.durationMinutes,
    startTime: input.startTime, endTime: input.endTime,
  })))
  const { services, catalog, exclude } = await load(reader, options, input, choices)
  const lines = plan(stages, services, options)
  const data = await snapshot(reader, catalog, Math.min(...lines.map(l => l.blockedStart)),
    Math.max(...lines.map(l => l.blockedEnd)), options.clock(), options, exclude)
  const reason = data.evaluate(lines, services)
  if (reason) return { available: false, reason }
  return { available: true, startTime: lines[0].startTime, endTime: lines[0].endTime }
}

export async function search(reader, options, input) {
  fields(input, [...common, 'range', 'resources', 'alternatives', 'projection', 'notBefore'])
  const { serviceId, range, projection = 'slots', guestCount = 1, durationMinutes } = input
  fields(range, ['from', 'to'])
  const { from, to } = range ?? {}
  requireThat([from, to].every(d => typeof d === 'string' && isValidDayKey(d)) &&
    from < to && Date.parse(to) - Date.parse(from) <= 90 * 86400000, 'invalid_range')
  requireThat(['slots', 'days', 'first', 'resources', 'summary'].includes(projection))
  requireThat(Number.isSafeInteger(guestCount) && guestCount > 0)
  const groups = selections(input)
  const choices = unique(groups.flatMap(g => g.resources))
  requireThat(choices.length <= 100)
  const now = options.clock()
  const earliest = input.notBefore === undefined ? now : Math.max(now, Date.parse(instant(input.notBefore)))
  const { services, service, catalog, duration, exclude } = await load(reader, options, input, choices)
  const midnight = day => combineDayKeyAndTime(day, '00:00', options.timezone).getTime()
  const data = await snapshot(reader, catalog,
    midnight(from) - (service.bufferTimeBefore ?? 0) * 60000,
    midnight(to) + (service.bufferTimeAfter ?? 0) * 60000,
    now, options, exclude)
  // A fixed search changes only the instants, never the resources or units.
  // Build its template lazily, so groups without candidates do no planning.
  const selectionsByGroup = groups.map(selection => {
    function planSlot({ start, end }) {
      const startTime = start.toISOString()
      const endTime = end.toISOString()
      const stages = selection.resources.map(resource =>
        ({ service: serviceId, resource, guestCount, startTime, endTime, durationMinutes }))
      return plan(stages, services, options)
    }
    let accepts
    function available(slot, sameDay) {
      if (service.durationType !== 'fixed' || !sameDay) {
        return !data.evaluate(planSlot(slot), services)
      }
      accepts ??= data.prepareFixed(planSlot(slot), service)
      return accepts(slot)
    }
    return { selection, keys: required(service, selection.resources), available }
  })
  const result = []
  const found = new Set()
  for (let date = from; date < to; date = addDaysToDayKey(date, 1)) {
    const offers = []
    const starts = new Set()
    let first = Infinity
    const localDates = new Map()
    for (const { selection, keys, available } of selectionsByGroup) {
      if (projection === 'resources' && found.has(selection)) continue
      let ranges
      for (const key of keys) {
        const hours = data.day(key, date)
        if (!hours.constrained) continue
        ranges = ranges ? intersectIntervals(ranges, hours.windows) : hours.windows
      }
      // A schedule-free pool adds no constraints. A completely unscheduled
      // resource has no advertised hours.
      for (const slot of candidates(ranges ?? [], service.durationType, duration, options.timezone, options.slotStepMinutes)) {
        const time = slot.start.getTime()
        if (time < earliest || starts.has(time)) continue
        // A missing local date or a midnight gap can resolve to an adjacent
        // day. Use the full evaluator in that case, just as an exact check does.
        if (service.durationType === 'fixed' && !localDates.has(time)) {
          localDates.set(time, getDayKeyInTimezone(slot.start, options.timezone))
        }
        if (!available(slot, localDates.get(time) === date)) continue
        if (projection === 'summary') {
          starts.add(time)
          first = Math.min(first, time)
          continue
        }
        if (projection === 'days') offers.push({ date })
        else offers.push({ date, ...selection, startTime: slot.start.toISOString(), endTime: slot.end.toISOString() })
        found.add(selection)
        if (projection !== 'slots') break
        requireThat(result.length + offers.length <= 50000, 'narrow_range', 413)
      }
      if (projection === 'days' && offers.length) break
    }
    if (projection === 'summary') {
      result.push({ date, slotCount: starts.size, firstAvailableAt: starts.size ? new Date(first).toISOString() : null })
      continue
    }
    if (projection !== 'days') offers.sort((a, b) => a.startTime.localeCompare(b.startTime))
    if (projection === 'first' && offers.length) return [offers[0]]
    for (const offer of offers) result.push(offer)
    if (projection === 'resources' && found.size === groups.length) break
  }
  return result
}
