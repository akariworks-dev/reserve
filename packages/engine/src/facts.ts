import type { Reader, Resource, Options, CalendarSnapshot } from './types.js'
import { requireThat } from '@reserve/contracts'
import { decision } from './decision.js'

// The host synchronizes calendars outside checkout. Capture plain data only,
// so no provider code or network request can run inside the write lock.
export function calendarFacts(providers: readonly CalendarSnapshot[]): CalendarSnapshot[] {
  requireThat(Array.isArray(providers), 'invalid_providers')
  const codes = new Set()
  return providers.map((input) => {
    const source = structuredClone(input)
    requireThat(
      source && typeof source.code === 'string' && source.code && !codes.has(source.code),
      'invalid_provider',
    )
    codes.add(source.code)
    const { version, asOf, maxAgeMs, intervals } = source
    requireThat(
      typeof version === 'string' &&
        version &&
        Number.isSafeInteger(asOf) &&
        Number.isSafeInteger(maxAgeMs) &&
        maxAgeMs >= 0 &&
        Array.isArray(intervals),
      'calendar_unavailable',
      503,
    )
    for (const row of intervals) {
      requireThat(
        row &&
          typeof row.resource === 'string' &&
          row.resource &&
          Number.isSafeInteger(row.blockedStart) &&
          Number.isSafeInteger(row.blockedEnd) &&
          Number.isFinite(new Date(row.blockedStart).getTime()) &&
          Number.isFinite(new Date(row.blockedEnd).getTime()) &&
          row.blockedStart < row.blockedEnd,
        'calendar_unavailable',
        503,
      )
    }
    return source
  })
}

export function decisionTime(options: Options) {
  const now = options.clock()
  requireThat(Number.isSafeInteger(now), 'invalid_clock')
  return now
}

// Lifetime: one query or one locked transaction attempt.
export async function snapshot(
  reader: Reader,
  resources: Map<string, Resource>,
  from: number,
  to: number,
  options: Options,
  exclude?: string,
) {
  const ids = [...resources.keys()]
  const busy = await reader.busy(ids, from, to, decisionTime(options), exclude)
  const now = decisionTime(options)
  const rows = busy.filter((row) => row.expiresAt == null || row.expiresAt > now)
  for (const { asOf, maxAgeMs, intervals } of options.providers) {
    requireThat(asOf <= now && now - asOf <= maxAgeMs, 'calendar_unavailable', 503)
    for (const { resource, blockedStart, blockedEnd } of intervals) {
      if (resources.has(resource) && blockedStart < to && blockedEnd > from) {
        rows.push({ resource, blockedStart, blockedEnd, units: resources.get(resource)!.quantity })
      }
    }
  }
  return { now, ...decision(resources, rows, now, options) }
}
