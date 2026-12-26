import type { BookingStorage, Reader } from '@akariworks/reserve/storage'
import type { NormalizedPlan } from '@akariworks/reserve-contracts'
import type { SeriesInput, SeriesPreview, SeriesSlot } from '@akariworks/reserve-contracts/series'
import type { Settings } from './context.js'
import { id, normalizePlan, requireThat } from '@akariworks/reserve-contracts'
import {
  createSeriesPlanner, prepareSeriesRequest, shiftPlan, type SeriesPlanner,
} from '@akariworks/reserve/series-support'
import { evaluateSeries } from './series-planner.js'
import { previewSeries } from './recurrence-preview.js'

export function seriesTemplate(input: SeriesInput) {
  const plan = normalizePlan(input.plan)
  const { autoAssign, sameAssignee } = input
  if (autoAssign === undefined) {
    requireThat(sameAssignee === undefined, 'invalid_assignment')
    return { plan }
  }
  requireThat(plan.definition && (sameAssignee === undefined || typeof sameAssignee === 'boolean'), 'invalid_assignment')
  return { plan, autoAssign: id(autoAssign), sameAssignee: sameAssignee ?? false }
}

export function previewAvailability(context: Settings & { storage: Reader }, input: SeriesInput) {
  return previewWithReader(() => prepareSeriesRequest(context).options(), input, context.storage)
}

export async function previewWithReader(resolve: ReturnType<typeof prepareSeriesRequest>['options'],
  input: SeriesInput, storage: Reader): Promise<SeriesPreview> {
  const slots = previewSeries(input.rule)
  const planner = createSeriesPlanner(resolve())
  const template = seriesTemplate(input)
  if (template.sameAssignee) return chooseCommonAssignee(storage, planner, template, slots, false)
  return evaluateSeries(storage, planner, slots, template.plan, template.autoAssign)
}

// Both paths pass a normalized plan. Creation requests locks only after receipt replay.
export async function chooseCommonAssignee(storage: Reader | BookingStorage, planner: SeriesPlanner,
  { plan: template, autoAssign }: { plan: NormalizedPlan; autoAssign: string },
  slots: SeriesSlot[], lock: boolean): Promise<SeriesPreview> {
  const { reader, index, candidates } = await planner.rankTeam(storage, shiftPlan(template, slots[0].startTime), autoAssign, lock)
  // Each candidate gets a fresh overlay for overlaps between occurrences.
  let expired: SeriesPreview | undefined
  for (const candidate of candidates) {
    const step = { ...template.steps[index], resourceIds: [candidate] }
    const fixed = { ...template, steps: template.steps.with(index, step) }
    const result = await evaluateSeries(reader, planner, slots, fixed, undefined, true)
    if (result.available) return { ...result, assignee: candidate }
    if (result.occurrences.some(row => !row.available && row.reason === 'pending_expired')) expired ??= result
  }
  // An otherwise valid assignment outlived its confirmation window. A fresh
  // pass with separate assignees would lose the reason and the original index.
  if (expired) return { ...expired, reason: 'pending_expired' }
  // Check all dates even if every candidate failed early. Missing calendar
  // coverage must still surface, and quota failures are not staffing problems.
  const separate = await evaluateSeries(reader, planner, slots, template, autoAssign)
  const blocked = separate.occurrences.find(row => !row.available && row.reason !== 'slot_taken')
  return {
    available: false, reason: blocked && !blocked.available ? blocked.reason : 'no_common_assignee',
    occurrences: separate.occurrences.map(row => ({
      index: row.index, day: row.day, startTime: row.startTime,
      available: false, reason: row.available ? 'no_common_assignee' : row.reason,
    })),
  }
}
