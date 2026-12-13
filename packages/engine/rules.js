import { slotStep } from './dist/domain/time.js'
import { capacityProfile, unitsFor } from './dist/domain/capacity.js'
import { deniedBy } from './dist/domain/bookingPolicies.js'
import { planReservation, InvalidPlan } from './dist/domain/reservationPlan.js'
import { resolveResourceDay } from './dist/domain/schedule.js'
import { resourceOffersService } from './dist/domain/resource.js'
import { getDayKeyInTimezone, isValidDayKey } from './dist/utilities/timezoneUtils.js'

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

export function fields(value, allowed) {
  requireThat(value && typeof value === 'object' && !Array.isArray(value))
  requireThat(Object.keys(value).every(key => allowed.includes(key)), 'unknown_field')
}

export function instant(value) {
  requireThat(typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/.test(value) &&
    isValidDayKey(value.slice(0, 10)) && Number.isFinite(Date.parse(value)), 'invalid_time')
  return new Date(value).toISOString()
}

export function normalize(stages) {
  requireThat(Array.isArray(stages) && stages.length > 0 && stages.length <= 16)
  return stages.map(stage => {
    fields(stage, ['service', 'resource', 'guestCount', 'startTime', 'endTime', 'durationMinutes'])
    const { guestCount = 1, durationMinutes } = stage
    requireThat(Number.isSafeInteger(guestCount) && guestCount > 0)
    return {
      service: id(stage.service), resource: id(stage.resource), guestCount,
      startTime: instant(stage.startTime),
      ...(stage.endTime === undefined ? {} : { endTime: instant(stage.endTime) }),
      ...(durationMinutes === undefined ? {} : { durationMinutes }),
    }
  })
}

export function durationFor(service, minutes, options) {
  if (minutes === undefined) return service.duration
  const limits = service.durationOverride
  requireThat(options.allowDurationOverride === true && service.durationType === 'fixed' && limits,
    'duration_forbidden', 403)
  requireThat(Number.isSafeInteger(minutes) && Number.isSafeInteger(limits.min) &&
    Number.isSafeInteger(limits.max) && limits.min >= 1 && limits.max <= 1440 &&
    minutes >= limits.min && minutes <= limits.max, 'invalid_duration')
  return minutes
}

export const unique = values => [...new Set(values)].sort()

export function required(service, resources) {
  return unique([...resources, ...service.requiredResources])
}

export function validateService(service) {
  requireThat(service?.active !== false && service, 'service_unavailable', 409)
  validateServiceShape(service)
}

export function validateServiceShape(service) {
  requireThat(['fixed', 'flexible', 'full-day'].includes(service.durationType) &&
    Number.isSafeInteger(service.duration) && service.duration > 0 &&
    service.duration <= 1440 && Array.isArray(service.requiredResources) &&
    service.requiredResources.length <= 32, 'invalid_service')
  service.requiredResources.forEach(id)
  if (service.durationOverride !== undefined) {
    const { min, max } = service.durationOverride ?? {}
    requireThat(service.durationType === 'fixed' && Number.isSafeInteger(min) &&
      Number.isSafeInteger(max) && min > 0 && min <= max && max <= 1440, 'invalid_duration')
  }
  for (const n of [service.bufferTimeBefore ?? 0, service.bufferTimeAfter ?? 0]) {
    requireThat(Number.isSafeInteger(n) && n >= 0 && n <= 1440, 'invalid_buffer')
  }
}

export function plan(stages, services, options) {
  const seen = new Set()
  for (const stage of stages) {
    const key = JSON.stringify([stage.resource, stage.startTime])
    requireThat(!seen.has(key), 'invalid_plan')
    seen.add(key)
    requireThat(services.get(stage.service)?.durationType !== 'flexible' || stage.endTime, 'invalid_plan')
  }
  let lines
  try {
    lines = planReservation(stages[0], stages.slice(1), services, {
      ...options,
      durationFor: (stage, service) => durationFor(service, stage.durationMinutes, options),
    }).lines
  } catch (error) {
    if (error instanceof InvalidPlan) throw new ReservationError('invalid_plan')
    throw error
  }
  for (const stage of stages) {
    if (stage.endTime === undefined) continue
    const actual = lines.find(l => l.resource === stage.resource && l.startTime === stage.startTime)
    requireThat(actual?.endTime === stage.endTime, 'end_time_mismatch')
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
  const clockTimes = new Map()
  function day(key, date) {
    const cache = days.get(key)
    if (!cache.has(date)) {
      cache.set(date, resolveResourceDay(resources.get(key).schedules, date, options.timezone, clockTimes))
    }
    return cache.get(date)
  }

  function eligible(resource, line, service) {
    return resource && resource.active !== false &&
      resourceOffersService(resource, line.service, service.requiredResources, line.resource)
  }

  function past(start) {
    return start < now || (options.pendingUntil === 'start' && start === now)
  }

  // Only for fixed candidates generated on the intersection of all shifts.
  // The planner has already expanded mandatory pools and deduplicated the
  // simultaneous allocations. Only occupied capacity and policies vary by time.
  function prepareFixed(lines, service) {
    const occupied = []
    for (const line of lines) {
      const resource = resources.get(line.resource)
      if (!eligible(resource, line, service)) return () => false
      const spare = resource.quantity - unitsFor(resource.capacityMode, line.guestCount)
      if (spare < 0) return () => false
      if (grouped.get(line.resource).length) {
        occupied.push({ peak: profiles.get(line.resource), spare })
      }
    }
    const before = Date.parse(lines[0].startTime) - lines[0].blockedStart
    const after = lines[0].blockedEnd - Date.parse(lines[0].endTime)
    return ({ start, end }) => {
      if (past(start.getTime())) return false
      if (occupied.length) {
        const from = before ? new Date(start.getTime() - before) : start
        const to = after ? new Date(end.getTime() + after) : end
        for (const { peak, spare } of occupied) {
          if (peak(from, to) > spare) return false
        }
      }
      if (!options.policies.length) return true
      const startTime = start.toISOString()
      const endTime = end.toISOString()
      const stages = lines.map(({ resource, service, guestCount }) =>
        ({ resource, service, guestCount, startTime, endTime }))
      return !deniedBy(options.policies, stages, options.timezone, now)
    }
  }

  // Check each stage at its own boundaries, including simultaneous sibling claims.
  function evaluate(lines, services) {
    const demands = new Map()
    const scheduled = new Map()
    for (const line of lines) {
      const resource = resources.get(line.resource)
      const service = services.get(line.service)
      if (!eligible(resource, line, service)) {
        return 'resource_unavailable'
      }
      const start = new Date(line.startTime)
      if (past(start.getTime())) return 'past'
      const hours = day(line.resource, getDayKeyInTimezone(start, options.timezone))
      const stage = JSON.stringify([line.service, line.startTime, line.endTime, line.guestCount])
      // The first instant of the intersection is the latest shift start.
      // Capacity-only pools contribute no anchor, even when they are listed first.
      const window = scheduled.get(stage) ?? { anchor: -Infinity, start, line, service }
      if (hours.constrained) {
        const shift = hours.windows.find(w => w.start <= start && start < w.end &&
          (service.durationType === 'full-day' || Date.parse(line.endTime) <= w.end.getTime()))
        if (!shift) return 'outside_schedule'
        window.anchor = Math.max(window.anchor, shift.start.getTime())
      }
      scheduled.set(stage, window)
      const list = demands.get(line.resource) ?? []
      list.push({
        blockedStart: new Date(line.blockedStart), blockedEnd: new Date(line.blockedEnd),
        units: unitsFor(resource.capacityMode, line.guestCount),
      })
      demands.set(line.resource, list)
    }
    for (const { anchor, start, line, service } of scheduled.values()) {
      if (!Number.isFinite(anchor)) return 'outside_schedule'
      if (options.allowOffGrid) continue
      const offset = start.getTime() - anchor
      const duration = service.durationType === 'fixed'
        ? (Date.parse(line.endTime) - start.getTime()) / 60000 : service.duration
      const step = slotStep(duration, options.slotStepMinutes) * 60000
      if (service.durationType === 'full-day' ? offset !== 0 : offset % step !== 0) return 'off_grid'
    }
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
  return { day, evaluate, prepareFixed }
}
