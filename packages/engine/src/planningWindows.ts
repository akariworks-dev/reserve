import type { TimeWindow } from './plan.js'
import { startBounds, type Dependency } from './requirements.js'

export type StepOffset = TimeWindow & { latestStart: number }

type Constraints = Dependency & { server?: Dependency; minimumDurationMs: number }

// Dependencies point backwards. Parallel siblings share elapsed time.
export function planningOffsets(steps: Constraints[], maxDurationMs: number) {
  const offsets: StepOffset[] = []
  for (const step of steps) {
    const start = Math.max(
      0, startBounds(step, offsets).first,
      step.server ? startBounds(step.server, offsets).first : 0,
    )
    const end = start + step.minimumDurationMs
    if (end > maxDurationMs) return
    offsets.push({ start, end, latestStart: maxDurationMs - Math.max(1, step.minimumDurationMs) })
  }
  // Reserve the longest mandatory suffix, not the sum of parallel branches.
  // Full-day ends are date-dependent and still checked on the actual path.
  if (Number.isFinite(maxDurationMs)) {
    for (let i = steps.length - 1; i > 0; i--) {
      const step = steps[i]
      constrainParent(step, offsets[i].latestStart)
      if (step.server) constrainParent(step.server, offsets[i].latestStart)
    }
  }
  function constrainParent({ parent, parallel, min }: Dependency, latest: number) {
    const gap = parallel ? 0 : steps[parent].minimumDurationMs + min
    offsets[parent].latestStart = Math.min(offsets[parent].latestStart, latest - gap)
  }
  return offsets
}

export function planningWindow(step: Constraints, path: TimeWindow[], latestOffset: number) {
  const request = startBounds(step, path)
  const server = step.server ? startBounds(step.server, path) : request
  const lastStart = path.length ? path[0].start + latestOffset : Infinity
  return {
    earliestStart: Math.max(request.first, server.first),
    latestStart: Math.min(request.last, server.last, lastStart),
    // A change to either parent can reopen an empty intersection.
    retryFromStep: Math.max(step.parent, step.server?.parent ?? -1),
  }
}
