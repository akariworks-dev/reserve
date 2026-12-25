import { gridStart } from './domain/time.js'
import type { IntervalWork } from './queryWork.js'
import type { DaySummary } from '@akariworks/reserve-contracts'
import { serviceBuffers, type Service } from './plan.js'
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

type Shift = { teams: string[][]; start: number; last: number }

type Grid = {
  start: number
  last: number
  shifts: Shift[]
}

type Settings = { work: IntervalWork; service: Service; guests: number; duration: number; step: number; timezone: string }

// A midnight rollback can briefly return to the previous date. In that case
// let the regular evaluator resolve each start against its actual local day.
function staysOnDate(date: string, timezone: string, start: number, last: number) {
  const zoned = (ms: number) => Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(timezone)
  const first = zoned(start)
  if (first.toPlainDate().toString() !== date || zoned(last).toPlainDate().toString() !== date) return false
  let change = first.getTimeZoneTransition('next')
  while (change && change.epochMilliseconds <= last) {
    if (change.toPlainDate().toString() !== date ||
        zoned(change.epochMilliseconds - 1).toPlainDate().toString() !== date) return false
    change = change.getTimeZoneTransition('next')
  }
  return true
}

export function intervalSummary(
  date: string, snapshot: Snapshot, groups: { keys: string[] }[], earliest: number, settings: Settings,
): DaySummary | undefined {
  const { overloads, hasOccupancy } = snapshot
  if (!overloads) return
  const { duration, step, timezone } = settings
  // Starts from different remainders can never coincide. Within a grid,
  // elapsed time keeps both occurrences of a repeated local hour distinct.
  const grids = new Map<number, Grid>()
  let previous: { start: number; end: number; shift: Shift } | undefined
  for (const { keys } of groups) {
    const ranges = commonHours(snapshot, keys, date)
    for (const range of ranges) {
      if (previous && previous.start === range.start && previous.end === range.end) {
        previous.shift.teams.push(keys)
        continue
      }
      const start = gridStart(range.start, earliest, step)
      if (start + duration > range.end) continue
      const last = start + Math.floor((range.end - duration - start) / step) * step
      // With at most three starts and no alternatives, individual checks
      // avoid setting up a grid and scanning the entire capacity profile.
      if (hasOccupancy && groups.length === 1 && ranges.length === 1 && last - start < 3 * step) return
      const phase = ((start % step) + step) % step
      const grid = grids.getOrInsertComputed(phase, () => ({ start, last, shifts: [] }))
      grid.start = Math.min(grid.start, start)
      grid.last = Math.max(grid.last, last)
      const shift = { teams: [keys], start, last }
      grid.shifts.push(shift)
      previous = { start: range.start, end: range.end, shift }
    }
  }
  if (timezone !== 'UTC' && grids.size) {
    let lower = Infinity
    let upper = -Infinity
    for (const grid of grids.values()) {
      lower = Math.min(lower, grid.start)
      upper = Math.max(upper, grid.last)
    }
    if (!staysOnDate(date, timezone, lower, upper)) return
  }
  let slotCount = 0
  let first = Infinity
  for (const grid of grids.values()) {
    if (!hasOccupancy && grid.shifts.length === 1) {
      slotCount += (grid.last - grid.start) / step + 1
      first = Math.min(first, grid.start)
      continue
    }
    const available = summarizeGrid(grid, overloads, settings)
    slotCount += available.count
    first = Math.min(first, available.first)
  }
  return { date, slotCount, firstAvailableAt: slotCount ? new Date(first).toISOString() : null }
}

function summarizeGrid(
  { start, last, shifts }: Grid, overloads: NonNullable<Snapshot['overloads']>,
  { work, service, guests, duration, step }: Settings,
) {
  const size = (last - start) / step + 1
  const { before, after } = serviceBuffers(service)
  const from = start - before
  const firstEnd = start + duration + after
  const to = firstEnd + (size - 1) * step
  const denied = new Uint32Array(Math.ceil(size / 32)).fill(0xffffffff)
  const team = new Uint32Array(denied.length)
  const block = (bits: Uint32Array, key: string, lower: number, upper: number) => {
    overloads(work, key, guests, lower, upper, (a, b) => {
      // A start i collides iff from + i*step < b and firstEnd + i*step > a.
      const first = Math.max(0, Math.floor((a - firstEnd) / step) + 1)
      const end = Math.min(size, Math.ceil((Math.min(b, upper) - from) / step))
      if (first < end) mark(bits, first, end)
    })
  }
  // An alternative can rescue any start except those blocked by mandatory pools.
  shiftsLoop: for (const shift of shifts) {
    const left = (shift.start - start) / step
    const right = (shift.last - start) / step + 1
    for (const keys of shift.teams) {
      team.fill(0)
      if (left > 0) mark(team, 0, left)
      if (right < size) mark(team, right, size)
      for (const key of keys) {
        if (!service.requiredResources.includes(key)) {
          block(team, key, shift.start - before, shift.last + duration + after)
        }
      }
      let remaining = 0
      for (let i = 0; i < denied.length; i++) {
        denied[i] &= team[i]
        remaining |= denied[i]
      }
      if (!remaining) break shiftsLoop
    }
  }
  for (const key of service.requiredResources) block(denied, key, from, to)
  let slotCount = size
  let first = 0
  for (const word of denied) {
    for (let bits = word; bits; bits &= bits - 1) slotCount--
  }
  if (!slotCount) return { count: 0, first: Infinity }
  while (denied[first >>> 5] & (1 << (first & 31))) first++
  return { count: slotCount, first: start + first * step }
}
