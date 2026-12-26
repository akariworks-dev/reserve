import type { Reader, Resource, Options, CalendarSnapshot } from './types.js'
import { requireThat } from '@akariworks/reserve-contracts'
import type { Claim } from './lifecycle.js'
import { transitionCheck } from './transitions.js'
import { nextState, requireTransition } from './lifecycle.js'
import { exceedsOwnerLimit, ownerActivity } from './quota.js'
import { activeOccupancy } from './domain/claimStatus.js'
import { decision, seriesChecks } from './decision.js'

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
    const coverage = source.coverage
    if (coverage !== undefined && coverage !== 'complete') {
      requireThat(
        coverage &&
          Number.isSafeInteger(coverage.from) &&
          Number.isSafeInteger(coverage.to) &&
          coverage.from < coverage.to,
        'calendar_unavailable',
        503,
      )
    }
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

export async function current(
  reader: Pick<Reader, 'claim'>,
  command: { claimId?: string; revision?: number },
  options: Options,
) {
  if (!command.claimId) return
  const claim = await reader.claim(command.claimId)
  requireThat(
    claim && claim.actor === options.actor && claim.plan?.definition?.id === options.offering?.id,
    'not_found',
    404,
  )
  if (command.revision !== undefined)
    requireThat(claim.revision === command.revision, 'stale_revision', 409)
  return claim
}

export function decisionTime(options: Options) {
  const now = options.clock()
  requireThat(Number.isSafeInteger(now) && Math.abs(now) <= 8_640_000_000_000_000, 'invalid_clock')
  return now
}

// Lifetime: one query or one locked transaction attempt.
export async function snapshot(
  reader: Reader,
  resources: Map<string, Resource>,
  from: number,
  to: number,
  options: Options,
  exclude?: string | Claim,
  loadWindow?: { from: number; to: number },
) {
  const checks = await loadSnapshot(reader, resources, from, to, options, exclude, { loadWindow })
  return { now: checks.now, ...seriesChecks(checks), internal: checks.internal }
}

export async function loadSnapshot(
  reader: Reader,
  resources: Map<string, Resource>,
  from: number,
  to: number,
  options: Options,
  exclude: string | Claim | undefined,
  { loadWindow, searchRange }: {
    loadWindow?: { from: number; to: number }
    searchRange?: { from: string; to: string }
  },
) {
  const ids = [...resources.keys()]
  const excludedId = typeof exclude === 'string' ? exclude : exclude?.id
  // Only internal occupancy contributes to the assignment score.
  const low = loadWindow ? Math.min(from, loadWindow.from) : from
  const high = loadWindow ? Math.max(to, loadWindow.to) : to
  const limit = options.maxActivePerOwner
  let busy, claims
  let now = decisionTime(options)
  for (let attempt = 0; ; attempt++) {
    const readAt = now
    busy = await reader.busy(ids, low, high, readAt, excludedId)
    claims = limit ? await ownerActivity(reader, options.actor, readAt) : []
    now = decisionTime(options)
    if (now >= readAt) break
    // Storage may have filtered out holds still active at the earlier time.
    // Retry both reads once under the same locks, then reject an unstable clock.
    requireThat(attempt === 0, 'invalid_clock')
  }
  const moving = typeof exclude === 'object' ? exclude : undefined
  if (moving) requireTransition(moving, 'reschedule', now, options)
  const ownerLimitReached = limit !== undefined && exceedsOwnerLimit(claims, {
    now, limit, incoming: 1, exclude: excludedId,
  })
  for (const requirement of [
    ...options.requiredCalendars,
    ...(options.definition?.requiredCalendars ?? []),
  ]) {
    const source = options.providers.find((p) => p.code === requirement.code)
    requireThat(
      source && now - source.asOf <= requirement.maxAgeMs && source.coverage !== undefined,
      'calendar_unavailable',
      503,
    )
  }
  const active = busy.filter((row) => activeOccupancy(row, now))
  const rows = loadWindow ? [...active] : active
  for (const { asOf, maxAgeMs, intervals, coverage } of options.providers) {
    if (coverage && coverage !== 'complete') {
      requireThat(coverage.from <= from && coverage.to >= to, 'calendar_unavailable', 503)
    }
    requireThat(asOf <= now && now - asOf <= maxAgeMs, 'calendar_unavailable', 503)
    for (const { resource, blockedStart, blockedEnd } of intervals) {
      if (resources.has(resource) && blockedStart < to && blockedEnd > from) {
        rows.push({ resource, blockedStart, blockedEnd, units: resources.get(resource)!.quantity })
      }
    }
  }
  // Advisory moves reuse the inspected visit times. Commands check a locked claim.
  const check = moving && transitionCheck(options, 'reschedule', now, moving)
  const checks = decision(
    resources, rows, now, options, ownerLimitReached, loadWindow ? { from, to } : undefined,
    moving && check
      ? (lines) => {
          const firstStart = () => Math.min(...lines.map((line) => line.startMs))
          return check(nextState('reschedule', moving, lines, now, options, firstStart), lines)
        }
      : undefined,
    searchRange,
  )
  return { now, ...checks, internal: active }
}
