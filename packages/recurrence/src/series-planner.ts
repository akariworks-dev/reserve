import type { Claim, Reader } from '@akariworks/reserve/storage'
import type { NormalizedPlan } from '@akariworks/reserve-contracts'
import type { SeriesPreview, SeriesSlot } from '@akariworks/reserve-contracts/series'
import { requireThat, ReservationError } from '@akariworks/reserve-contracts'
import { shiftPlan, type SeriesPlanner } from '@akariworks/reserve/series-support'
import { previewCatalog } from './catalog.js'
import { proposals } from './proposals.js'

export function creationIssue(startTime: string, expiresAt: number | null, now: number, pendingUntil: SeriesPlanner['pendingUntil']) {
  const start = Date.parse(startTime)
  if (start < now || (start === now && pendingUntil === 'start')) return 'past'
  if (expiresAt !== null && expiresAt <= now) return 'pending_expired'
}

export async function evaluateSeries(storage: Reader, planner: SeriesPlanner, slots: SeriesSlot[],
  template: NormalizedPlan, autoAssign?: string, stopOnConflict = false): Promise<SeriesPreview> {
  // Later reads can cross the start of an earlier proposal. Its allocations
  // and quota may have changed later results, so rebuild the whole overlay once.
  for (let attempt = 0; ; attempt++) {
    const { occurrences, accepted } = await evaluatePass(storage, planner, slots, template, autoAssign, stopOnConflict)
    const result: SeriesPreview = { available: accepted.size === slots.length, occurrences }
    if (stopOnConflict && !result.available) return { available: false, occurrences: [] }
    const now = planner.clock()
    requireThat(Number.isSafeInteger(now), 'invalid_clock')
    let elapsed: SeriesSlot | undefined
    for (const [i, row] of result.occurrences.entries()) {
      if (!row.available) continue
      const { index, day, startTime } = row
      const reason = creationIssue(startTime, accepted.get(index)!.expiresAt, now, planner.pendingUntil)
      if (reason === 'past') {
        elapsed = row
        break
      }
      // Retrying here would silently grant the proposal a new confirmation window.
      if (reason) {
        result.available = false
        result.occurrences[i] = { index, day, startTime, available: false, reason }
      }
    }
    if (!elapsed) return result
    if (stopOnConflict) return { available: false, occurrences: [] }
    if (attempt) {
      throw Object.assign(new ReservationError('past', 409), { occurrence: elapsed.index })
    }
  }
}

async function evaluatePass(storage: Reader, planner: SeriesPlanner, slots: SeriesSlot[],
  template: NormalizedPlan, autoAssign: string | undefined, stopOnConflict: boolean) {
  const { actor } = planner
  const accepted = new Map<number, Claim>()
  const overlay = proposals()
  // Only successful proposals contribute to future occupancy and owner limits.
  const reader: Reader = {
    claim: id => storage.claim(id),
    ...previewCatalog(storage),
    async ownerClaims(owner, now) {
      return [...await storage.ownerClaims(owner, now), ...accepted.values()]
    },
    async ownerActivity(owner, now) {
      const current = await (storage.ownerActivity?.(owner, now) ?? storage.ownerClaims(owner, now))
      return [...current, ...accepted.values()]
    },
    async busy(ids, from, to, now) {
      return overlay.merge(await storage.busy(ids, from, to, now), ids, from, to, now)
    },
  }

  const occurrences: SeriesPreview['occurrences'] = []
  for (const slot of slots) {
    const visit = await planner.propose(reader, shiftPlan(template, slot.startTime), autoAssign)
    if (!visit.available) {
      if (stopOnConflict) break
      occurrences.push({ ...slot, available: false, reason: visit.reason })
      continue
    }
    const { plan, state } = visit
    accepted.set(slot.index, { id: 'preview-' + slot.index, revision: 1, actor, ...state })
    overlay.add(state)
    occurrences.push({ ...slot, available: true, plan })
  }
  return { accepted, occurrences }
}
