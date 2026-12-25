import { gridStart, type Seek } from './domain/time.js'
import { MINUTE_MS } from './domain/units.js'
import { serviceBuffers } from './plan.js'
import type { IntervalWork } from './queryWork.js'
import type { rangeService, Snapshot } from './ranges.js'

// Only discard starts proven to exceed capacity. The first remaining slot
// still goes through the normal evaluator, including its local-day check.
export function capacitySeek(
  snapshot: Snapshot, spec: ReturnType<typeof rangeService>, guests: number, work: IntervalWork,
) {
  const { overloads, hasOccupancy } = snapshot
  const { service, minimumDurationMs: duration, gridMinutes } = spec
  if (!hasOccupancy || !overloads || service.durationType !== 'fixed') return
  const step = gridMinutes * MINUTE_MS
  const { before, after } = serviceBuffers(service)
  return (keys: string[]): Seek => (start, limit) => {
    let next = start
    while (next + duration <= limit) {
      const current = next
      for (const key of keys) {
        // A free prefix needs no scan of the rest of the shift.
        overloads(work, key, guests, current - before, current + duration + after, (_, release) => {
          next = gridStart(start, release + before, step)
          return next + duration > limit ? release : next + duration + after
        })
        // A jump can introduce a conflict with a previously checked key.
        if (next !== current) break
      }
      if (next === current) break
    }
    return next
  }
}
