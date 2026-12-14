// Named-resource prototype. Never hide allocations outside the validated batch.
import { fields, requireThat } from '@akariworks/reserve-contracts'
import { memoryStorage } from '@akariworks/reserve-testing'
import { addDaysToDayKey, getDayKeyInTimezone } from '@akariworks/reserve/series-support'
import { previewSeries } from './recurrence-preview.js'

export function normalizeShift(input) {
  fields(input, ['days', 'time', 'fold'])
  const { days = 0, time, fold = 'earlier' } = input
  requireThat(Number.isInteger(days) && Math.abs(days) <= 365, 'invalid_days')
  requireThat(typeof time === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time), 'invalid_time')
  requireThat(['earlier', 'later'].includes(fold), 'invalid_fold')
  return { days, time, fold }
}

export function moveSchedule(series, selection, shift, now) {
  const { timeZone } = series.rule
  const byIndex = new Map(series.occurrences.map(row => [row.index, row.booking]))
  const moves = []
  for (const { index, revision } of selection.command.targets) {
    const booking = byIndex.get(index)
    const start = Math.min(...booking.plan.steps.map(step => Date.parse(step.startTime)))
    const day = getDayKeyInTimezone(new Date(start), timeZone)
    const first = addDaysToDayKey(day, shift.days)
    const [slot] = previewSeries({ first, timeZone, time: shift.time, fold: shift.fold, frequency: 'daily', count: 1 })
    if (Date.parse(slot.startTime) === start) {
      selection.skipped.push({ index, reason: 'unchanged' })
      continue
    }
    requireThat(Date.parse(slot.startTime) > now, 'past_start', 409)
    moves.push({ index, revision, startTime: slot.startTime, id: booking.id, start })
  }
  selection.skipped.sort((a, b) => a.index - b.index)
  selection.command.shift = shift
  selection.command.targets = moves.map(({ index, revision, startTime }) => ({ index, revision, startTime }))
  return moves
}

// In preview the database is read-only and the engine saves into an in-memory
// overlay. On commit each saved allocation immediately becomes visible in SQL.
export function moveStorage(journal, moves, preview) {
  const { store } = journal
  const pending = new Set(moves.map(move => move.id))
  const overlay = preview ? memoryStorage({ resources: [], services: [] }) : undefined
  const writer = overlay ?? store
  return {
    ...store,
    transaction: work => writer.transaction(tx => work({
      ...tx,
      // Only the in-memory preview needs its reads redirected. A writer must
      // retain the transaction's fresh claim read after locking resources.
      ...(overlay && {
        claim: store.claim, services: store.services,
        resources: store.resources, ownerClaims: store.ownerClaims,
      }),
      async busy(ids, from, to, now, exclude) {
        requireThat(pending.has(exclude), 'invalid_targets')
        const busy = await journal.busy(ids, from, to, now, pending)
        if (overlay) busy.push(...await tx.busy(ids, from, to, now, exclude))
        return busy
      },
      async save(claim) {
        await tx.save(claim)
        if (!overlay) pending.delete(claim.id)
      },
    })),
  }
}
