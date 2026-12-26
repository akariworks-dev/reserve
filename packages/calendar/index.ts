import type { CalendarSnapshot } from '@akariworks/reserve'
import { checkedBinding, collect, fresh, type Refresh, refreshSettings, valid } from './snapshot.js'

export { toSnapshot } from './snapshot.js'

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

type Entry = Refresh & {
  published: number
  snapshot?: CalendarSnapshot
}

// A binding owns one rolling window. Replacing the entry invalidates every
// request holding the previous object, even if the same identifiers return.
export function createCalendarStore(options: {
  clock?: () => number
  maxPages?: number
  retries?: number
} = {}): CalendarStore {
  const settings = refreshSettings(options)
  const { clock } = settings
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
      const binding = checkedBinding(input)
      if (lookup(binding)) return
      const previous = entries.get(key(binding))
      valid(previous?.binding.bindingId !== binding.bindingId)
      entries.set(key(binding), { binding, published: 0 })
      previous?.retryController?.abort()
    },
    revoke,
    read(binding) {
      const snapshot = lookup(binding)?.snapshot
      if (snapshot && fresh(snapshot, clock()))
        return {
          ...snapshot,
          coverage: typeof snapshot.coverage === 'object' ? { ...snapshot.coverage } : snapshot.coverage,
          intervals: snapshot.intervals.map(row => ({ ...row })),
        }
    },
    async refresh(input, window, source) {
      const entry = lookup(input)
      valid(entry)
      const { binding } = entry
      const attempt = ++sequence
      const current = () => lookup(binding) === entry && entry.published < attempt
      const snapshot = await collect(entry, window, source, settings, current)
      if (!snapshot) {
        if (current()) revoke(binding)
        return false
      }
      valid(fresh(snapshot, clock()))
      if (!current()) return false
      entry.snapshot = snapshot
      entry.published = attempt
      return true
    },
  }
}
