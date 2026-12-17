import { proposals } from './proposals.js'
import { id, normalizePlan, requireThat, ReservationError } from '@akariworks/reserve-contracts'
import { prepareSeriesRequest } from '@akariworks/reserve/series-support'
import { assessVisit, rankTeam } from './series-planner.js'
import { previewSeries } from './recurrence-preview.js'

export function seriesAssignment({ autoAssign, sameAssignee }, plan) {
  if (autoAssign === undefined) {
    requireThat(sameAssignee === undefined, 'invalid_assignment')
    return {}
  }
  requireThat(plan.definition && (sameAssignee === undefined || typeof sameAssignee === 'boolean'), 'invalid_assignment')
  return { autoAssign: id(autoAssign), sameAssignee: sameAssignee ?? false }
}

export async function previewAvailability(context, input) {
  const slots = previewSeries(input.rule)
  const options = prepareSeriesRequest(context).options()
  const plan = normalizePlan(input.plan)
  const assignment = seriesAssignment(input, plan)
  if (!assignment.sameAssignee) return evaluateSeries(context.storage, options, slots, plan, assignment.autoAssign)
  return chooseCommonAssignee(context.storage, options, { plan, ...assignment }, slots, false)
}

// Both paths pass a normalized plan. Creation requests locks only after receipt replay.
export async function chooseCommonAssignee(storage, options, { plan: template, autoAssign }, slots, lock) {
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
    available: false, reason: blocked?.reason ?? 'no_common_assignee',
    occurrences: separate.occurrences.map(row => ({
      index: row.index, day: row.day, startTime: row.startTime,
      available: false, reason: row.reason ?? 'no_common_assignee',
    })),
  }
}

async function evaluateSeries(storage, options, slots, template, autoAssign, stopOnConflict = false) {
  // Later reads can cross the start of an earlier proposal. Its allocations
  // and quota may have changed later results, so rebuild the whole overlay once.
  for (let attempt = 0; ; attempt++) {
    const result = await evaluatePass(storage, options, slots, template, autoAssign, stopOnConflict)
    if (!result.occurrences) return result
    const now = options.clock()
    requireThat(Number.isSafeInteger(now), 'invalid_clock')
    const elapsed = result.occurrences.find(row => {
      if (!row.available) return false
      const start = Date.parse(row.startTime)
      return start < now || (options.pendingUntil === 'start' && start === now)
    })
    if (!elapsed) return result
    if (stopOnConflict) return { available: false }
    if (attempt) {
      const error = new ReservationError('past', 409)
      error.occurrence = elapsed.index
      throw error
    }
  }
}

async function evaluatePass(storage, options, slots, template, autoAssign, stopOnConflict) {
  const { actor } = options
  const accepted = []
  const overlay = proposals()
  // Only successful proposals contribute to future occupancy and owner limits.
  const reader = {
    services: ids => storage.services(ids),
    resources: ids => storage.resources(ids),
    async ownerClaims(owner, now) {
      return [...await storage.ownerClaims(owner, now), ...accepted]
    },
    async busy(ids, from, to, now) {
      return [...await storage.busy(ids, from, to, now), ...await overlay.busy(ids, from, to, now)]
    },
  }

  const occurrences = []
  for (const slot of slots) {
    const { reason, lines, plan } = await assessVisit(reader, options, template, slot.startTime, autoAssign)
    if (reason) {
      if (stopOnConflict) return { available: false }
      occurrences.push({ ...slot, available: false, reason })
      continue
    }
    accepted.push({ id: 'preview-' + slot.index, actor, status: 'pending', expiresAt: null, lines })
    overlay.add({ lines, expiresAt: null })
    occurrences.push({ ...slot, available: true, plan })
  }
  return { available: accepted.length === occurrences.length, occurrences }
}
