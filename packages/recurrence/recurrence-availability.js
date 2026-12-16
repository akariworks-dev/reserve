import { proposals } from './proposals.js'
import { id, normalizePlan, requireThat, ReservationError } from '@akariworks/reserve-contracts'
import {
  definitions, assignmentFor, ranked, calendarFacts, snapshot, shiftPlan,
  prepare, assess, configure, validateTimezone,
} from '@akariworks/reserve/series-support'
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
  return planSeries(context, input, previewSeries(input.rule), false)
}

// Called only inside the joined series transaction, after receipt replay.
export function chooseCommonAssignee(context, input, slots) {
  return planSeries(context, input, slots, true)
}

export function seriesOptions({
  actor, clock = Date.now, timezone = 'UTC', providers = [],
  rules, plugins, policies, transitionPolicies, definitions: offers, offering,
}) {
  validateTimezone(timezone)
  const { settings, defaults, calendars } = configure({ rules, plugins, policies, transitionPolicies })
  return {
    ...settings, ...defaults, requiredCalendars: calendars,
    actor: id(actor), principal: actor, clock, timezone, newId: () => globalThis.crypto.randomUUID(),
    providers: calendarFacts(providers), offering: definitions(offers).select(offering),
    allowDurationOverride: false, allowOffGrid: false, allowExpiredReschedule: false,
  }
}

async function planSeries(context, input, slots, lock) {
  const { storage, actor } = context
  const options = seriesOptions(context)
  const template = normalizePlan(input.plan)
  const { autoAssign, sameAssignee } = seriesAssignment(input, template)
  if (!sameAssignee) return evaluateSeries(storage, options, slots, template, autoAssign)

  const first = shiftPlan(template, slots[0].startTime)
  let prepared = await prepare(storage, first, options)
  let assignment = assignmentFor(prepared, autoAssign)
  const ids = [...new Set([...assignment.ids, ...prepared.lines.map(line => line.resource)])]
  let resources
  if (lock) {
    const catalog = await storage.transaction(async tx => {
      await tx.lockKey('owner', actor)
      const services = [...prepared.catalog.keys()]
      // Some adapters acquire the locks without returning catalog rows.
      // Keep fallback reads on that same transaction after the wait.
      return await tx.lock(ids, services) ?? {
        services: await tx.services(services), resources: await tx.resources(ids),
      }
    })
    prepared = await prepare(storage, first, options, undefined, catalog.services)
    assignment = assignmentFor(prepared, autoAssign)
    resources = catalog.resources
    requireThat(ids.every(id => resources.has(id)) &&
      prepared.lines.every(line => resources.has(line.resource)), 'catalog_changed', 409)
  } else {
    resources = await storage.resources(ids)
    requireThat(ids.every(key => resources.has(key)), 'unknown_resource_or_service', 404)
  }
  const reader = teamReader(storage, prepared.catalog, resources)
  const facts = await snapshot(reader, resources, prepared.from, prepared.to, prepared.options, undefined, assignment)
  // Rank on the first included visit. A candidate must pass the entire schedule
  // with a fresh overlay, including overlaps between different occurrences.
  for (const candidate of ranked(assignment, facts, resources)) {
    const fixed = structuredClone(template)
    fixed.steps[assignment.index].resourceIds = [candidate]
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

// Share only underlying reads within one search. Candidate-specific proposed
// allocations and owner counts are held by evaluateSeries, never in this cache.
function teamReader(storage, catalog, resources) {
  const team = [...resources.keys()]
  const windows = new Map()
  let claims
  return {
    services: async () => catalog,
    resources: async ids => new Map(ids.map(key => [key, resources.get(key)])),
    ownerClaims: (actor, now) => claims ??= storage.ownerClaims(actor, now),
    async busy(ids, from, to, now) {
      const key = from + ':' + to
      if (!windows.has(key)) windows.set(key, await storage.busy(team, from, to, now))
      return windows.get(key).filter(row => ids.includes(row.resource))
    },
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
    const shifted = shiftPlan(template, slot.startTime)
    const prepared = await prepare(reader, shifted, options)
    const assignment = assignmentFor(prepared, autoAssign)
    const { reason, lines, plan } = await assess(reader, prepared, undefined, undefined, assignment)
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
