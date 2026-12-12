import { capacityProfile, unitsFor } from './dist/domain/capacity.js'
import { deniedBy } from './dist/domain/bookingPolicies.js'
import { planReservation, InvalidPlan } from './dist/domain/reservationPlan.js'
import { resolveResourceDay } from './dist/domain/schedule.js'
import { resourceOffersService } from './dist/domain/resource.js'
import { getDayKeyInTimezone } from './dist/utilities/timezoneUtils.js'

export class ReservationError extends Error {
  constructor(code, status = 400) {
    super(code)
    this.code = code
    this.status = status
  }
}

export function requireThat(value, code = 'invalid_input', status = 400) {
  if (!value) throw new ReservationError(code, status)
}

export function id(value) {
  requireThat(typeof value === 'string' && value.length > 0 && value.length <= 128)
  return value
}

export const unique = values => [...new Set(values)].sort()

export function required(service, resources) {
  return unique([...resources, ...service.requiredResources])
}

export function validateService(service) {
  requireThat(service?.active !== false && service, 'service_unavailable', 409)
  requireThat(['fixed', 'flexible', 'full-day'].includes(service.durationType) &&
    Number.isSafeInteger(service.duration) && service.duration > 0 &&
    service.duration <= 1440 && Array.isArray(service.requiredResources) &&
    service.requiredResources.length <= 32, 'invalid_service')
  service.requiredResources.forEach(id)
  for (const n of [service.bufferTimeBefore ?? 0, service.bufferTimeAfter ?? 0]) {
    requireThat(Number.isSafeInteger(n) && n >= 0 && n <= 1440, 'invalid_buffer')
  }
}

export function plan(stages, services, options) {
  let lines
  try {
    lines = planReservation(stages[0], stages.slice(1), services, options).lines
  } catch (error) {
    if (error instanceof InvalidPlan) throw new ReservationError('invalid_plan')
    throw error
  }
  return lines.map(line => {
    const service = services.get(line.service)
    return {
      ...line,
      blockedStart: Date.parse(line.startTime) - (service.bufferTimeBefore ?? 0) * 60000,
      blockedEnd: Date.parse(line.endTime) + (service.bufferTimeAfter ?? 0) * 60000,
    }
  })
}

// Lifetime: one query, or one locked transaction attempt. Never stored in a client.
export async function snapshot(reader, resources, from, to, now, options, exclude) {
  const ids = [...resources.keys()]
  const rows = [...await reader.busy(ids, from, to, now, exclude)]
  if (options.externalBusy) {
    // One bounded, tenant-scoped batch. Prefer a local synchronized source during writes.
    const controller = new AbortController()
    let timer
    try {
      const intervals = await Promise.race([
        options.externalBusy({ ids: [...ids], from, to, now, signal: controller.signal }),
        new Promise((_, reject) => {
          timer = setTimeout(() => { controller.abort(); reject(Error('timeout')) }, options.calendarTimeoutMs)
        }),
      ])
      if (!Array.isArray(intervals)) throw Error('Invalid calendar response')
      for (const { resource, blockedStart, blockedEnd } of intervals) {
        rows.push({ resource, blockedStart, blockedEnd, units: resources.get(resource).quantity })
      }
    } catch {
      throw new ReservationError('calendar_unavailable', 503)
    } finally {
      clearTimeout(timer)
    }
  }
  const grouped = new Map(ids.map(key => [key, []]))
  for (const row of rows) {
    requireThat(grouped.has(row.resource) && Number.isSafeInteger(row.units) && row.units > 0 &&
      Number.isFinite(row.blockedStart) && row.blockedStart < row.blockedEnd &&
      Number.isFinite(row.blockedEnd), 'invalid_occupancy', 503)
    grouped.get(row.resource).push({
      ...row, blockedStart: new Date(row.blockedStart), blockedEnd: new Date(row.blockedEnd),
    })
  }
  const profiles = new Map()
  const days = new Map()
  for (const [key, resource] of resources) {
    requireThat(Number.isSafeInteger(resource.quantity) && resource.quantity > 0 &&
      ['per-guest', 'per-reservation'].includes(resource.capacityMode) &&
      Array.isArray(resource.schedules), 'invalid_resource')
    profiles.set(key, capacityProfile(grouped.get(key)))
    days.set(key, new Map())
  }
  function day(key, date) {
    const cache = days.get(key)
    if (!cache.has(date)) {
      cache.set(date, resolveResourceDay(resources.get(key).schedules, date, options.timezone))
    }
    return cache.get(date)
  }

  // Check each stage at its own boundaries, including simultaneous sibling claims.
  function evaluate(lines, services) {
    const demands = new Map()
    const scheduled = new Map()
    for (const line of lines) {
      const resource = resources.get(line.resource)
      const service = services.get(line.service)
      if (!resource || resource.active === false ||
          !resourceOffersService(resource, line.service, service.requiredResources, line.resource)) {
        return 'resource_unavailable'
      }
      const start = new Date(line.startTime)
      if (start.getTime() < now) return 'past'
      const hours = day(line.resource, getDayKeyInTimezone(start, options.timezone))
      const stage = JSON.stringify([line.service, line.startTime, line.endTime, line.guestCount])
      scheduled.set(stage, hours.constrained || scheduled.get(stage) || false)
      if (hours.constrained && !hours.windows.some(w => w.start <= start && start < w.end &&
        (service.durationType === 'full-day' || Date.parse(line.endTime) <= w.end.getTime()))) {
        return 'outside_schedule'
      }
      const list = demands.get(line.resource) ?? []
      list.push({
        blockedStart: new Date(line.blockedStart), blockedEnd: new Date(line.blockedEnd),
        units: unitsFor(resource.capacityMode, line.guestCount),
      })
      demands.set(line.resource, list)
    }
    if ([...scheduled.values()].includes(false)) return 'outside_schedule'
    for (const [key, entries] of demands) {
      const quantity = resources.get(key).quantity
      if (entries.length === 1) {
        const [entry] = entries
        if (profiles.get(key)(entry.blockedStart, entry.blockedEnd) + entry.units > quantity) {
          return 'slot_taken'
        }
      } else {
        const peak = capacityProfile([...grouped.get(key), ...entries])
        if (entries.some(e => peak(e.blockedStart, e.blockedEnd) > quantity)) return 'slot_taken'
      }
    }
    if (deniedBy(options.policies, lines, options.timezone, now)) return 'policy_denied'
    return null
  }
  return { day, evaluate }
}
