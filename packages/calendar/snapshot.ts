import type { CalendarSnapshot } from '@akariworks/reserve'
import { requireThat } from '@akariworks/reserve-contracts'
import type { Binding, BusyBatch, CalendarSource, CalendarWindow, createCalendarStore } from './index.js'

export function valid(value: unknown): asserts value {
  requireThat(!!value, 'calendar_unavailable', 503)
}

export function checkedBinding({ scope, bindingId, code, resource, maxAgeMs }: Binding) {
  for (const id of [scope, bindingId, code, resource]) valid(typeof id === 'string' && id.trim())
  valid(Number.isSafeInteger(maxAgeMs) && maxAgeMs >= 0)
  return Object.freeze({ scope, bindingId, code, resource, maxAgeMs })
}

export function refreshSettings(options: Parameters<typeof createCalendarStore>[0] = {}) {
  const { clock = Date.now, maxPages = 100, retries = 2 } = options
  valid(Number.isSafeInteger(maxPages) && maxPages > 0)
  valid(Number.isSafeInteger(retries) && retries >= 0)
  return { clock, maxPages, retries }
}

function instant(value: number) {
  return Number.isSafeInteger(value) && Math.abs(value) <= 8_640_000_000_000_000
}

export function fresh({ asOf, maxAgeMs }: Pick<CalendarSnapshot, 'asOf' | 'maxAgeMs'>, now: number) {
  return instant(now) && now >= asOf && now - asOf <= maxAgeMs
}

type Intervals = CalendarSnapshot['intervals'][number][]

function append(intervals: Intervals, binding: Binding, coverage: CalendarWindow,
  page: Pick<BusyBatch, 'scope' | 'bindingId' | 'version' | 'busy'>, expectedVersion?: string) {
  const { scope, bindingId, version, busy } = page
  valid(scope === binding.scope && bindingId === binding.bindingId)
  valid(expectedVersion === undefined || version === expectedVersion)
  valid(typeof version === 'string' && version.trim() && Array.isArray(busy))
  for (const row of busy) {
    valid(instant(row?.start) && instant(row?.end) && row.start < row.end)
    const blockedStart = Math.max(coverage.from, row.start)
    const blockedEnd = Math.min(coverage.to, row.end)
    if (blockedStart < blockedEnd)
      intervals.push({ resource: binding.resource, blockedStart, blockedEnd })
  }
  return version
}

function windowOf(window: CalendarWindow) {
  const { from, to } = window ?? {}
  valid(instant(from) && instant(to) && from < to)
  return Object.freeze({ from, to })
}

export function toSnapshot(binding: Binding, batch: BusyBatch): CalendarSnapshot {
  valid(batch?.complete === true)
  const { asOf } = batch
  valid(instant(asOf))
  const checked = checkedBinding(binding)
  const coverage = windowOf(batch.coverage)
  const intervals: Intervals = []
  const version = append(intervals, checked, coverage, batch)
  return { code: checked.code, version, asOf, maxAgeMs: checked.maxAgeMs, coverage: { ...coverage }, intervals }
}

export type Refresh = { binding: Readonly<Binding>; retryController?: AbortController }

function waitForRetry(entry: Refresh, delay: number) {
  entry.retryController ??= new AbortController()
  const { signal } = entry.retryController
  return new Promise<void>(resolve => {
    const timer = setTimeout(finish, delay)
    function finish() {
      clearTimeout(timer)
      signal.removeEventListener('abort', finish)
      resolve()
    }
    signal.addEventListener('abort', finish)
  })
}

// Collect a complete observation before either store publishes it. In memory a
// superseded attempt stops early. PostgreSQL fences publication by generation.
export async function collect(entry: Refresh, window: CalendarWindow, source: CalendarSource,
  { clock, maxPages, retries }: ReturnType<typeof refreshSettings>, current = () => true) {
  const { binding } = entry
  const coverage = windowOf(window)
  const asOf = clock()
  valid(instant(asOf))
  const age = { asOf, maxAgeMs: binding.maxAgeMs }
  const intervals: Intervals = []
  const seen = new Set<string>()
  let cursor: string | undefined
  let version: string | undefined
  while (current()) {
    valid(fresh(age, clock()))
    const page = await source({ binding, coverage, cursor })
    if (!current()) return
    valid(page && typeof page === 'object')
    if ('revoked' in page) {
      valid(page.revoked === true)
      return
    }
    if ('retryAfterMs' in page) {
      const delay = page.retryAfterMs
      valid(retries-- > 0 && Number.isSafeInteger(delay) && delay >= 0 && delay <= 2147483647)
      valid(clock() + delay <= asOf + binding.maxAgeMs)
      if (!current()) return
      await waitForRetry(entry, delay)
      continue
    }
    valid(page.coverage?.from === coverage.from && page.coverage.to === coverage.to)
    version = append(intervals, binding, coverage, page, version)
    if (page.complete === true) {
      valid(page.cursor === undefined)
      return { code: binding.code, version, ...age, coverage, intervals }
    }
    cursor = page.cursor
    valid(page.complete === false && typeof cursor === 'string' && cursor.trim())
    valid(!seen.has(cursor) && seen.size + 1 < maxPages)
    seen.add(cursor)
  }
}
