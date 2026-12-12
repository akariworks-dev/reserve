import { candidates } from './dist/domain/time.js'
import { intersectIntervals } from './dist/utilities/slotUtils.js'
import { addDaysToDayKey, combineDayKeyAndTime, isValidDayKey } from './dist/utilities/timezoneUtils.js'
import { id, plan, required, requireThat, snapshot, unique, validateService } from './rules.js'

export async function search(reader, options, input) {
  const { range, resources, projection = 'slots', guestCount = 1 } = input ?? {}
  const serviceId = id(input?.serviceId)
  const { from, to } = range ?? {}
  requireThat([from, to].every(d => typeof d === 'string' && isValidDayKey(d)) &&
    from < to && Date.parse(to) - Date.parse(from) <= 90 * 86400000, 'invalid_range')
  requireThat(['slots', 'days', 'first', 'resources'].includes(projection))
  requireThat(Number.isSafeInteger(guestCount) && guestCount > 0)
  const any = resources?.anyOf
  const all = resources?.allOf
  requireThat((any === undefined) !== (all === undefined))
  const selected = any ?? all
  requireThat(Array.isArray(selected) && selected.length > 0 && selected.length <= 100)
  const choices = unique(selected.map(id))
  // Every allOf selection must fit into one atomic checkout.
  requireThat(!all || choices.length <= 16, 'too_many_stages')
  const groups = any ? choices.map(key => [key]) : [choices]
  const now = options.clock()
  const services = await reader.services([serviceId])
  const service = services.get(serviceId)
  validateService(service)
  const ids = required(service, choices)
  const catalog = await reader.resources(ids)
  requireThat(ids.every(key => catalog.has(key)), 'unknown_resource', 404)
  const midnight = day => combineDayKeyAndTime(day, '00:00', options.timezone).getTime()
  const data = await snapshot(reader, catalog,
    midnight(from) - (service.bufferTimeBefore ?? 0) * 60000,
    midnight(to) + (service.bufferTimeAfter ?? 0) * 60000,
    now, options)
  const result = []
  const found = new Set()
  for (let date = from; date < to; date = addDaysToDayKey(date, 1)) {
    const offers = []
    for (const group of groups) {
      if (projection === 'resources' && found.has(group[0])) continue
      let ranges
      for (const key of required(service, group)) {
        const hours = data.day(key, date)
        if (!hours.constrained) continue
        ranges = ranges ? intersectIntervals(ranges, hours.windows) : hours.windows
      }
      // A schedule-free pool adds no constraints. A completely unscheduled
      // resource has no advertised hours.
      for (const slot of candidates(ranges ?? [], service.durationType, service.duration, options.timezone)) {
        if (slot.start.getTime() < now) continue
        const startTime = slot.start.toISOString()
        const endTime = slot.end.toISOString()
        const stages = group.map(resource => ({ service: serviceId, resource, guestCount, startTime, endTime }))
        const lines = plan(stages, services, options)
        if (data.evaluate(lines, services)) continue
        if (projection === 'days') offers.push({ date })
        else offers.push({ date, resources: group, startTime, endTime })
        found.add(group[0])
        if (projection !== 'slots') break
        requireThat(result.length + offers.length <= 50000, 'narrow_range', 413)
      }
      if (projection === 'days' && offers.length) break
    }
    if (projection !== 'days') offers.sort((a, b) => a.startTime.localeCompare(b.startTime))
    if (projection === 'first' && offers.length) return [offers[0]]
    for (const offer of offers) result.push(offer)
    if (projection === 'resources' && found.size === groups.length) break
  }
  return result
}
