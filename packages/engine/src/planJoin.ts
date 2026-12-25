import type { PlanOffer } from '@akariworks/reserve-contracts'
import { createCandidateIndexes, type Candidate, type CandidateContext } from './candidateIndex.js'
import { bindPlan } from './definitions.js'
import { planningWindow } from './planningWindows.js'

export function joinPlans(
  context: CandidateContext, limit: number, projection: 'plans' | 'starts',
) {
  const { stepSpecs, maxDurationMs, snapshot, services, options, work, spend } = context
  const path: Candidate[] = []
  // A two-step plan has no intermediate join to check.
  const capacity = stepSpecs.length > 2 ? snapshot.createPartialCapacity() : undefined
  let acceptedStart: number | undefined
  const candidateIndexes = createCandidateIndexes(context, () => path[0].start, () => acceptedStart)
  const results: PlanOffer[] = []
  // Return the deepest choice that can still change this result.
  function join(index: number, latestEnd: number, prefixSize: number): number {
    let hasCandidate = false
    const window = planningWindow(stepSpecs[index], path, context.offsets[index].latestStart)
    for (const row of candidateIndexes[index](window.earliestStart, window.latestStart)) {
      hasCandidate = true
      work.combinations++
      const start = index ? path[0].start : row.start
      const end = Math.max(latestEnd, row.end)
      spend(1)
      if (end > start + maxDurationMs) continue
      const complete = index + 1 === stepSpecs.length
      const lineCount = prefixSize + row.lines.length
      spend(lineCount)
      if (!complete && capacity && !capacity.tryPush(row.lines)) continue
      path.push(row)
      let retryFromStep = index
      if (complete) {
        const lines = index === 0 ? row.lines : path.flatMap(candidate => candidate.lines)
        const plan = { steps: path.map((c) => c.step) }
        work.evaluations++
        if (!snapshot.evaluate(lines, services, plan, path)) {
          if (projection === 'starts') acceptedStart = start
          results.push({
            plan: bindPlan(options, structuredClone(plan)),
            startTime: new Date(start).toISOString(),
            endTime: new Date(end).toISOString(),
          })
        }
      } else {
        retryFromStep = join(index + 1, end, lineCount)
        capacity?.pop(row.lines)
      }
      path.pop()
      if (retryFromStep < index) {
        work.prunedBranches++
        return retryFromStep
      }
      // Unwind only after accepting a complete plan. A veto or conflict must
      // leave all other alternatives at this same instant available.
      if (results.length === limit || (index > 0 && acceptedStart === start)) return index - 1
    }
    // Only an empty window is independent of the rest of the path.
    return hasCandidate ? index - 1 : window.retryFromStep
  }
  join(0, -Infinity, 0)
  if (results.length === limit) work.stop = 'limit'
  return results
}
