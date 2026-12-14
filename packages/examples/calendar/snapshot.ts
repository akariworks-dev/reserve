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
  function check(valid: boolean) {
    requireThat(valid, 'calendar_unavailable', 503)
  }
  for (const id of [binding.scope, binding.bindingId, binding.code, binding.resource, batch?.version])
    check(typeof id === 'string' && id.trim().length > 0)
  check(Number.isSafeInteger(binding.maxAgeMs) && binding.maxAgeMs >= 0)
  check(batch.scope === binding.scope && batch.bindingId === binding.bindingId)
  check(batch.complete === true && instant(batch.asOf) && Array.isArray(batch.busy))
  const { from, to } = batch.coverage ?? {}
  check(instant(from) && instant(to) && from < to)

  const intervals = []
  for (const row of batch.busy) {
    check(instant(row?.start) && instant(row?.end) && row.start < row.end)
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
