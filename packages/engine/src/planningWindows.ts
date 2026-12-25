import type { TimeWindow } from './plan.js'
import { startBounds, type Dependency } from './requirements.js'

type Constraints = Dependency & { server?: Dependency; minimumDurationMs: number }

// Dependencies point backwards. Parallel siblings share elapsed time.
export function minimumOffsets(steps: Constraints[], maxDurationMs: number) {
  const offsets: TimeWindow[] = []
  for (const step of steps) {
    const start = Math.max(
      0, startBounds(step, offsets).first,
      step.server ? startBounds(step.server, offsets).first : 0,
    )
    const end = start + step.minimumDurationMs
    if (end > maxDurationMs) return
    offsets.push({ start, end })
  }
  return offsets
}

export function planningWindow(step: Constraints, path: TimeWindow[], maxDurationMs: number) {
  const request = startBounds(step, path)
  const server = step.server ? startBounds(step.server, path) : request
  const lastStart = path.length ? path[0].start + maxDurationMs - 1 : Infinity
  return {
    earliestStart: Math.max(request.first, server.first),
    latestStart: Math.min(request.last, server.last, lastStart),
    // A change to either parent can reopen an empty intersection.
    retryFromStep: Math.max(step.parent, step.server?.parent ?? -1),
  }
}
