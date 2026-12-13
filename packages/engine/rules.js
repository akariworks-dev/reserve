import { slotStep } from './dist/domain/time.js'
import { capacityProfile, unitsFor } from './dist/domain/capacity.js'
import { deniedBy } from './dist/policies.js'
import { planIntent, stageKey } from './dist/plan.js'
import { id, requireThat, ReservationError } from './dist/input.js'
import { resolveResourceDay } from './dist/domain/schedule.js'
import { getDayKeyInTimezone } from './dist/utilities/timezoneUtils.js'

export { fields, id, instant, normalize, requireThat, ReservationError } from './dist/input.js'
export { durationFor } from './dist/plan.js'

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
  return planIntent({ version: 1, stages }, services, options)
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
      const { scheduleMode, schedules } = resources.get(key)
      const hours = scheduleMode === 'capacity-only'
        ? { constrained: false, windows: [] }
        : resolveResourceDay(schedules, date, options.timezone, clockTimes)
      if (scheduleMode === 'required') hours.constrained = true
      cache.set(date, hours)
    }
    return cache.get(date)
  }

  function eligible(resource, line, service) {
    if (!resource || resource.active === false || (line.role !== undefined && resource.role !== line.role)) {
      return false
    }
    const offered = resource.services ?? []
    switch (resource.serviceAccess) {
      case 'none': return false
      case 'all': return true
      case 'selected': return offered.includes(line.service)
      case undefined:
        // Existing catalogs allow an unassigned resource or a required pool.
        return !offered.length || offered.includes(line.service) || service.requiredResources.includes(line.resource)
      default: return false
    }
  }

  function allocate(line) {
    const resource = resources.get(line.resource)
    return {
      ...line, units: unitsFor(resource.capacityMode, line.guestCount),
      ...(resource.role === undefined ? {} : { role: resource.role }),
    }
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
    const template = options.policies.length ? lines.map(allocate) : []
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
      const blockedStart = start.getTime() - before
      const blockedEnd = end.getTime() + after
      const allocations = template.map(line => ({ ...line, startTime, endTime, blockedStart, blockedEnd }))
      return !deniedBy(options.policies, allocations, options.timezone, now)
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
      const stage = stageKey(line)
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
    if (options.policies.length && deniedBy(options.policies, lines.map(allocate), options.timezone, now)) {
      return 'policy_denied'
    }
    return null
  }
  return { day, evaluate, prepareFixed, allocate }
}
