// Named-resource prototype. Never hide allocations outside the validated batch.
import { fields, requireThat } from '@akariworks/reserve-contracts'
import { memoryStorage } from '@akariworks/reserve-testing'
import { addDaysToDayKey, getDayKeyInTimezone } from '../engine/dist/utilities/timezoneUtils.js'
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
export function moveStorage(client, scope, store, moves, preview) {
  const pending = new Set(moves.map(move => move.id))
  const overlay = preview ? memoryStorage({ resources: [], services: [] }) : undefined
  const writer = overlay ?? store
  return {
    ...store,
    transaction: work => writer.transaction(tx => work({
      ...tx,
      claim: store.claim,
      services: store.services,
      resources: store.resources,
      ownerClaims: store.ownerClaims,
      async busy(ids, from, to, now, exclude) {
        requireThat(pending.has(exclude), 'invalid_targets')
        const { rows } = await client.query(`
          SELECT resource, low, high, units, expires FROM reserve_core.allocations
          WHERE scope=$1 AND resource=ANY($2) AND high>$3 AND low<$4
          AND (expires IS NULL OR expires>$5) AND claim <> ALL($6::text[])`,
        [scope, ids, from, to, now, [...pending]])
        const busy = rows.map(row => ({
          resource: row.resource, blockedStart: Number(row.low), blockedEnd: Number(row.high),
          units: Number(row.units), expiresAt: row.expires === null ? null : Number(row.expires),
        }))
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
