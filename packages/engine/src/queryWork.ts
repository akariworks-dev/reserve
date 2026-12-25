import { requireThat } from '@akariworks/reserve-contracts'

type Counts = {
  candidates: number
  evaluations: number
  intervalScans?: number
}

type SearchWork = Counts & { kind: 'search'; stop: 'complete' | 'limit' | 'output_limit' | 'error' }
type PlanWork = Counts & {
  kind: 'planner'
  combinations: number
  prunedBranches: number
  maxIndexRows?: number
  units: number
  budget: number
  stop: 'complete' | 'limit' | 'budget' | 'error'
}

export type IntervalWork = Pick<Counts, 'intervalScans'>

export type QueryWork = Readonly<SearchWork | PlanWork>

// Private per-call counters. The observer sees only the frozen final values.
export function searchWork(details?: { query?: QueryWork }) {
  const work: SearchWork = { kind: 'search', candidates: 0, evaluations: 0, stop: 'complete' }
  if (details) details.query = work
  return work
}

export function plannerWork(details?: { query?: QueryWork }) {
  const work: PlanWork = {
    kind: 'planner',
    candidates: 0,
    evaluations: 0,
    combinations: 0,
    prunedBranches: 0,
    units: 0,
    budget: 100_000,
    stop: 'complete',
  }
  if (details) details.query = work
  // Count resource expansion and unsuccessful combinations as well as matches.
  function spend(cost: number) {
    if (work.units + cost > work.budget) {
      work.stop = 'budget'
      requireThat(false, 'narrow_range', 413)
    }
    work.units += cost
  }
  return { work, spend }
}
