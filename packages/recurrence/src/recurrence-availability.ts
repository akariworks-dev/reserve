import type { Claim, Reader, Storage } from '@akariworks/reserve/storage'
import type { NormalizedPlan } from '@akariworks/reserve-contracts'
import type { SeriesInput, SeriesPreview, SeriesSlot } from '@akariworks/reserve-contracts/series'
import type { Settings } from './context.js'
import type { Options } from './series-planner.js'
import { previewCatalog } from './catalog.js'
import { proposals } from './proposals.js'
import { id, normalizePlan, requireThat, ReservationError } from '@akariworks/reserve-contracts'
import { prepareSeriesRequest } from '@akariworks/reserve/series-support'
import { assessVisit, rankTeam } from './series-planner.js'
import { previewSeries } from './recurrence-preview.js'

export function seriesAssignment({ autoAssign, sameAssignee }: SeriesInput, plan: NormalizedPlan) {
  if (autoAssign === undefined) {
    requireThat(sameAssignee === undefined, 'invalid_assignment')
    return {}
  }
  requireThat(plan.definition && (sameAssignee === undefined || typeof sameAssignee === 'boolean'), 'invalid_assignment')
  return { autoAssign: id(autoAssign), sameAssignee: sameAssignee ?? false }
}

export function previewAvailability(context: Settings & { storage: Reader }, input: SeriesInput) {
  return previewWithReader(context, input, context.storage)
}

export async function previewWithReader(context: Settings, input: SeriesInput, storage: Reader): Promise<SeriesPreview> {
  const slots = previewSeries(input.rule)
  const options = prepareSeriesRequest(context).options()
  const plan = normalizePlan(input.plan)
  const assignment = seriesAssignment(input, plan)
  if (!assignment.sameAssignee) return evaluateSeries(storage, options, slots, plan, assignment.autoAssign)
  return chooseCommonAssignee(storage, options, { plan, ...assignment }, slots, false)
}

// Both paths pass a normalized plan. Creation requests locks only after receipt replay.
export async function chooseCommonAssignee(storage: Reader | Storage, options: Options,
  { plan: template, autoAssign }: { plan: NormalizedPlan; autoAssign: string },
  slots: SeriesSlot[], lock: boolean): Promise<SeriesPreview> {
  const { reader, index, candidates } = await rankTeam(storage, options, template, slots[0].startTime, autoAssign, lock)
  // Each candidate gets a fresh overlay for overlaps between occurrences.
  for (const candidate of candidates) {
    const fixed = structuredClone(template)
    fixed.steps[index].resourceIds = [candidate]
    const result = await evaluateSeries(reader, options, slots, fixed, undefined, true)
    if (result.available) return { ...result, assignee: candidate }
  }
  // Check all dates even if every candidate failed early. Missing calendar
  // coverage must still surface, and quota failures are not staffing problems.
  const separate = await evaluateSeries(reader, options, slots, template, autoAssign)
  const blocked = separate.occurrences.find(row => !row.available && row.reason !== 'slot_taken')
  return {
    available: false, reason: blocked && !blocked.available ? blocked.reason : 'no_common_assignee',
    occurrences: separate.occurrences.map(row => ({
      index: row.index, day: row.day, startTime: row.startTime,
      available: false, reason: row.available ? 'no_common_assignee' : row.reason,
    })),
  }
}

async function evaluateSeries(storage: Reader, options: Options, slots: SeriesSlot[],
  template: NormalizedPlan, autoAssign?: string, stopOnConflict = false): Promise<SeriesPreview> {
  // Later reads can cross the start of an earlier proposal. Its allocations
  // and quota may have changed later results, so rebuild the whole overlay once.
  for (let attempt = 0; ; attempt++) {
    const result = await evaluatePass(storage, options, slots, template, autoAssign, stopOnConflict)
    if (stopOnConflict && !result.available) return result
    const now = options.clock()
    requireThat(Number.isSafeInteger(now), 'invalid_clock')
    const elapsed = result.occurrences.find(row => {
      if (!row.available) return false
      const start = Date.parse(row.startTime)
      return start < now || (options.pendingUntil === 'start' && start === now)
    })
    if (!elapsed) return result
    if (stopOnConflict) return { available: false, occurrences: [] }
    if (attempt) {
      throw Object.assign(new ReservationError('past', 409), { occurrence: elapsed.index })
    }
  }
}

async function evaluatePass(storage: Reader, options: Options, slots: SeriesSlot[],
  template: NormalizedPlan, autoAssign: string | undefined, stopOnConflict: boolean): Promise<SeriesPreview> {
  const { actor } = options
  const accepted: Claim[] = []
  const overlay = proposals()
  // Only successful proposals contribute to future occupancy and owner limits.
  const reader: Reader = {
    claim: id => storage.claim(id),
    ...previewCatalog(storage),
    async ownerClaims(owner, now) {
      return [...await storage.ownerClaims(owner, now), ...accepted]
    },
    async busy(ids, from, to, now) {
      return [...await storage.busy(ids, from, to, now), ...await overlay.busy(ids, from, to, now)]
    },
  }

  const occurrences: SeriesPreview['occurrences'] = []
  for (const slot of slots) {
    const { reason, lines, plan } = await assessVisit(reader, options, template, slot.startTime, autoAssign)
    if (reason) {
      if (stopOnConflict) return { available: false, occurrences: [] }
      occurrences.push({ ...slot, available: false, reason })
      continue
    }
    accepted.push({ id: 'preview-' + slot.index, revision: 1, actor, status: 'pending', expiresAt: null, lines })
    overlay.add({ lines, expiresAt: null })
    occurrences.push({ ...slot, available: true, plan })
  }
  return { available: accepted.length === occurrences.length, occurrences }
}
