import type { CalendarSnapshot } from '@akariworks/reserve'
import { requireThat } from '@akariworks/reserve-contracts'

// Trusted host configuration. Rotate bindingId on any change to the mapping.
export type Binding = {
  scope: string
  bindingId: string
  code: string
  resource: string
  maxAgeMs: number
}

// Provider adapters must resolve pagination, time zones and event status first.
export type BusyBatch = {
  scope: string
  bindingId: string
  version: string
  asOf: number
  coverage: { from: number; to: number }
  complete: boolean
  busy: readonly { start: number; end: number }[]
}

function instant(value: number) {
  return Number.isSafeInteger(value) && Number.isFinite(new Date(value).getTime())
}

export function toSnapshot(binding: Binding, batch: BusyBatch): CalendarSnapshot {
  available(batch?.complete === true)
  return normalize(binding, batch)
}

function normalize(binding: Binding, batch: Omit<BusyBatch, 'complete'>): CalendarSnapshot {
  for (const id of [binding.scope, binding.bindingId, binding.code, binding.resource, batch?.version])
    available(typeof id === 'string' && id.trim().length > 0)
  available(Number.isSafeInteger(binding.maxAgeMs) && binding.maxAgeMs >= 0)
  available(batch.scope === binding.scope && batch.bindingId === binding.bindingId)
  available(instant(batch.asOf) && Array.isArray(batch.busy))
  const { from, to } = batch.coverage ?? {}
  available(instant(from) && instant(to) && from < to)

  const intervals = []
  for (const row of batch.busy) {
    available(instant(row?.start) && instant(row?.end) && row.start < row.end)
    const blockedStart = Math.max(from, row.start)
    const blockedEnd = Math.min(to, row.end)
    if (blockedStart < blockedEnd)
      intervals.push({ resource: binding.resource, blockedStart, blockedEnd })
  }
  return {
    code: binding.code, version: batch.version, asOf: batch.asOf,
    maxAgeMs: binding.maxAgeMs, coverage: { from, to }, intervals,
  }
}

export type CalendarWindow = Readonly<{ from: number; to: number }>
export type CalendarPage = Omit<BusyBatch, 'asOf' | 'complete'> & (
  | { complete: true; cursor?: never }
  | { complete: false; cursor: string }
)
export type CalendarSource = (request: Readonly<{
  binding: Readonly<Binding>
  coverage: CalendarWindow
  cursor?: string
}>) => Promise<CalendarPage | { revoked: true } | { retryAfterMs: number }>

export type CalendarStore = {
  bind(binding: Binding): void
  revoke(binding: Binding): void
  read(binding: Binding): CalendarSnapshot | undefined
  refresh(binding: Binding, coverage: CalendarWindow, source: CalendarSource): Promise<boolean>
}

type Entry = {
  binding: Readonly<Binding>
  published: number
  snapshot?: CalendarSnapshot
  retryController?: AbortController
}

function waitForRetry(entry: Entry, delay: number) {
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

function available(condition: unknown): asserts condition {
  requireThat(!!condition, 'calendar_unavailable', 503)
}

// A binding owns one rolling window. Replacing the entry invalidates every
// request holding the previous object, even if the same identifiers return.
export function createCalendarStore(options: {
  clock?: () => number
  maxPages?: number
  retries?: number
} = {}): CalendarStore {
  const { clock = Date.now, maxPages = 100, retries = 2 } = options
  available(Number.isSafeInteger(maxPages) && maxPages > 0)
  available(Number.isSafeInteger(retries) && retries >= 0)
  const entries = new Map<string, Entry>()
  const key = ({ scope, code }: Binding) => JSON.stringify([scope, code])
  let sequence = 0

  function lookup(binding: Binding) {
    const entry = entries.get(key(binding))
    if (entry && entry.binding.bindingId === binding.bindingId &&
        entry.binding.resource === binding.resource && entry.binding.maxAgeMs === binding.maxAgeMs)
      return entry
  }

  function revoke(binding: Binding) {
    const entry = lookup(binding)
    if (!entry) return
    entries.delete(key(binding))
    entry.retryController?.abort()
  }

  return {
    bind(input) {
      const { scope, bindingId, code, resource, maxAgeMs } = input
      const binding = Object.freeze({ scope, bindingId, code, resource, maxAgeMs })
      for (const id of [scope, bindingId, code, resource])
        available(typeof id === 'string' && id.trim())
      available(Number.isSafeInteger(maxAgeMs) && maxAgeMs >= 0)
      if (lookup(binding)) return
      const previous = entries.get(key(binding))
      available(previous?.binding.bindingId !== bindingId)
      entries.set(key(binding), { binding, published: 0 })
      previous?.retryController?.abort()
    },
    revoke,
    read(binding) {
      const snapshot = lookup(binding)?.snapshot
      if (!snapshot) return
      const now = clock()
      if (instant(now) && now >= snapshot.asOf && now - snapshot.asOf <= snapshot.maxAgeMs)
        return {
          ...snapshot,
          coverage: typeof snapshot.coverage === 'object' ? { ...snapshot.coverage } : snapshot.coverage,
          intervals: snapshot.intervals.map(row => ({ ...row })),
        }
    },
    async refresh(input, window, source) {
      const entry = lookup(input)
      available(entry)
      const { binding } = entry
      const { from, to } = window
      available(instant(from) && instant(to) && from < to)
      const coverage = Object.freeze({ from, to })
      const attempt = ++sequence
      const asOf = clock()
      available(instant(asOf))
      const current = () => lookup(binding) === entry && entry.published < attempt
      const seen = new Set<string>()
      const intervals: CalendarSnapshot['intervals'][number][] = []
      let cursor: string | undefined
      let version: string | undefined
      let remaining = retries
      while (current()) {
        const started = clock()
        available(instant(started) && started >= asOf && started - asOf <= binding.maxAgeMs)
        const page = await source({ binding, coverage, cursor })
        if (!current()) return false
        available(page && typeof page === 'object')
        if ('revoked' in page) {
          available(page.revoked === true)
          if (current()) revoke(binding)
          return false
        }
        if ('retryAfterMs' in page) {
          const delay = page.retryAfterMs
          available(remaining-- > 0 && Number.isSafeInteger(delay) && delay >= 0 && delay <= 2147483647)
          available(clock() + delay <= asOf + binding.maxAgeMs)
          if (!current()) return false
          await waitForRetry(entry, delay)
          continue
        }
        available(page.coverage?.from === from && page.coverage.to === to)
        available(version === undefined || version === page.version)
        version = page.version
        const part = normalize(binding, {
          scope: page.scope, bindingId: page.bindingId, version, asOf,
          coverage, busy: page.busy,
        })
        for (const row of part.intervals) intervals.push(row)
        if (page.complete === true) {
          available(page.cursor === undefined)
          const now = clock()
          available(instant(now) && now >= asOf && now - asOf <= binding.maxAgeMs)
          if (!current()) return false
          entry.snapshot = { ...part, intervals }
          entry.published = attempt
          return true
        }
        cursor = page.cursor
        available(page.complete === false && typeof cursor === 'string' && cursor.trim())
        available(!seen.has(cursor) && seen.size + 1 < maxPages)
        seen.add(cursor)
      }
      return false
    },
  }
}
