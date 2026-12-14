// Workspace prototype. The host supplies a scoped reader and trusted settings.
import { id, normalizePlan } from '@akariworks/reserve-contracts'
import { definitions } from '../engine/dist/definitions.js'
import { calendarFacts } from '../engine/dist/facts.js'
import { shiftPlan } from '../engine/dist/plan.js'
import { prepare, assess } from '../engine/dist/planning.js'
import { configure } from '../engine/dist/plugins.js'
import { validateTimezone } from '../engine/dist/utilities/timezoneUtils.js'
import { previewSeries } from './recurrence-preview.js'

export async function previewAvailability({
  storage, actor, clock = Date.now, timezone = 'UTC', providers = [],
  rules, plugins, policies, definitions: offers, offering,
}, { rule, plan }) {
  validateTimezone(timezone)
  const { settings, defaults, calendars } = configure({ rules, plugins, policies })
  const options = {
    ...settings, ...defaults, requiredCalendars: calendars,
    actor: id(actor), principal: actor, clock, timezone,
    providers: calendarFacts(providers), offering: definitions(offers).select(offering),
    allowDurationOverride: false, allowOffGrid: false,
  }
  const template = normalizePlan(plan)
  const accepted = []
  const allocations = new Map()
  // Only successful proposals contribute to future occupancy and owner limits.
  const reader = {
    services: ids => storage.services(ids),
    resources: ids => storage.resources(ids),
    async ownerClaims(owner, now) {
      return [...await storage.ownerClaims(owner, now), ...accepted]
    },
    async busy(ids, from, to, now) {
      const rows = [...await storage.busy(ids, from, to, now)]
      for (const resource of ids) {
        for (const row of allocations.get(resource) ?? []) {
          if (row.blockedStart < to && row.blockedEnd > from) rows.push(row)
        }
      }
      return rows
    },
  }

  const occurrences = []
  for (const slot of previewSeries(rule)) {
    const shifted = shiftPlan(template, slot.startTime)
    const prepared = await prepare(reader, shifted, options)
    const { reason, lines } = await assess(reader, prepared)
    if (reason) {
      occurrences.push({ ...slot, available: false, reason })
      continue
    }
    accepted.push({ id: 'preview-' + slot.index, actor, status: 'pending', expiresAt: null, lines })
    for (const line of lines) {
      if (!allocations.has(line.resource)) allocations.set(line.resource, [])
      allocations.get(line.resource).push(line)
    }
    occurrences.push({ ...slot, available: true, plan: shifted })
  }
  return { available: accepted.length === occurrences.length, occurrences }
}
