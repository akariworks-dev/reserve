import type { DaySummary } from '@akariworks/reserve-contracts'
import { serviceBuffers, type Service, type TimeWindow } from './plan.js'
import { commonHours, type Snapshot } from './ranges.js'

// Each bit represents a start on the shift's grid, not a minute of occupancy.
function mark(bits: Uint32Array, first: number, end: number) {
  const left = first >>> 5
  const right = (end - 1) >>> 5
  const head = -1 << (first & 31)
  const tail = -1 >>> (31 - ((end - 1) & 31))
  if (left === right) bits[left] |= head & tail
  else {
    bits[left] |= head
    bits.fill(0xffffffff, left + 1, right)
    bits[right] |= tail
  }
}

export function intervalSummary(
  date: string, snapshot: Snapshot, groups: { keys: string[] }[], earliest: number,
  service: Service, guests: number, duration: number, step: number,
): DaySummary | undefined {
  const { overloads } = snapshot
  if (!overloads) return
  // All alternatives must advertise the same grid. Discover that before any capacity work.
  let shift: TimeWindow | undefined
  const teams = []
  for (const { keys } of groups) {
    const ranges = commonHours(snapshot, keys, date)
    if (!ranges.length) continue
    shift ??= ranges[0]
    if (ranges.length !== 1 || shift.start !== ranges[0].start || shift.end !== ranges[0].end) return
    teams.push(keys)
  }
  const empty = { date, slotCount: 0, firstAvailableAt: null }
  if (!shift) return empty
  const start = shift.start + Math.max(0, Math.ceil((earliest - shift.start) / step)) * step
  const size = Math.floor((shift.end - start - duration) / step) + 1
  if (size <= 0) return empty
  const { before, after } = serviceBuffers(service)
  const from = start - before
  const firstEnd = start + duration + after
  const to = firstEnd + (size - 1) * step
  const denied = new Uint32Array(Math.ceil(size / 32)).fill(0xffffffff)
  const team = new Uint32Array(denied.length)
  const block = (bits: Uint32Array, key: string) => {
    overloads(key, guests, from, to, (a, b) => {
      // A start i collides iff from + i*step < b and firstEnd + i*step > a.
      const first = Math.max(0, Math.floor((a - firstEnd) / step) + 1)
      const end = Math.min(size, Math.ceil((b - from) / step))
      if (first < end) mark(bits, first, end)
    })
  }
  // An alternative can rescue any start except those blocked by mandatory pools.
  for (const keys of teams) {
    team.fill(0)
    for (const key of keys) {
      if (!service.requiredResources.includes(key)) block(team, key)
    }
    let remaining = 0
    for (let i = 0; i < denied.length; i++) {
      denied[i] &= team[i]
      remaining |= denied[i]
    }
    if (!remaining) break
  }
  for (const key of service.requiredResources) block(denied, key)
  let slotCount = size
  let first = 0
  for (const word of denied) {
    for (let bits = word; bits; bits &= bits - 1) slotCount--
  }
  if (!slotCount) return empty
  while (denied[first >>> 5] & (1 << (first & 31))) first++
  return { date, slotCount, firstAvailableAt: new Date(start + first * step).toISOString() }
}
