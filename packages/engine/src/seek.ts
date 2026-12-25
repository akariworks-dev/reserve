import type { Seek } from './domain/time.js'
import { serviceBuffers, type Service } from './plan.js'
import type { Snapshot } from './ranges.js'

// Only discard starts proven to exceed capacity. The first remaining slot
// still goes through the normal evaluator, including its local-day check.
export function capacitySeek(
  overloads: NonNullable<Snapshot['overloads']>, service: Service, guests: number, duration: number, step: number,
) {
  const { before, after } = serviceBuffers(service)
  return (keys: string[]): Seek => (start, limit) => {
    let next = start
    while (next + duration <= limit) {
      const current = next
      for (const key of keys) {
        overloads(key, guests, current - before, limit + after, (a, b) => {
          if (a >= next + duration + after) return false
          // All later starts collide until the leading buffer clears b.
          // Keep the original grid even when the block ends between steps.
          next = start + Math.ceil((b + before - start) / step) * step
          if (next + duration > limit) return false
        })
        // A jump can introduce a conflict with a previously checked key.
        if (next !== current) break
      }
      if (next === current) break
    }
    return next
  }
}
