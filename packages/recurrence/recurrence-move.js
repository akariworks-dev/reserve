// Named-resource prototype. Never hide allocations outside the validated batch.
import { fields, requireThat } from '@akariworks/reserve-contracts'
import { proposals } from './proposals.js'
import { addDaysToDayKey, getDayKeyInTimezone } from '@akariworks/reserve/series-support'
import { localStartResolver } from './recurrence-preview.js'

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
  const resolve = localStartResolver(timeZone, shift.time, shift.fold)
  const moves = []
  for (const { index, revision } of selection.command.targets) {
    const booking = byIndex.get(index)
    const start = Math.min(...booking.plan.steps.map(step => Date.parse(step.startTime)))
    const day = getDayKeyInTimezone(new Date(start), timeZone)
    const first = addDaysToDayKey(day, shift.days)
    const startTime = resolve(first, index)
    if (Date.parse(startTime) === start) {
      selection.skipped.push({ index, reason: 'unchanged' })
      continue
    }
    requireThat(Date.parse(startTime) > now, 'past_start', 409)
    moves.push({ index, revision, startTime, id: booking.id, start })
  }
  selection.skipped.sort((a, b) => a.index - b.index)
  selection.command.shift = shift
  selection.command.targets = moves.map(({ index, revision, startTime }) => ({ index, revision, startTime }))
  return moves
}

// Preview runs against a read-only snapshot. Each target is visited once with a
// fresh key. Stage its allocation only after the entire command succeeds.
function previewWriter(store) {
  const overlay = proposals()
  const ignore = async () => {}
  return async work => {
    let proposed
    const receipt = await work({
      claim: store.claim, services: store.services, resources: store.resources,
      ownerClaims: store.ownerClaims, busy: overlay.busy,
      lock: ignore, lockKey: ignore, lockCommand: ignore,
      command: ignore, record: ignore, enqueue: ignore, queueHead: ignore, setDelivery: ignore,
      async save(claim) { proposed = claim },
    })
    if (proposed) overlay.add(proposed)
    return receipt
  }
}

export function moveStorage(journal, moves, preview) {
  const { store } = journal
  const pending = new Set(moves.map(move => move.id))
  const transaction = preview ? previewWriter(store) : store.transaction.bind(store)
  return {
    ...store,
    transaction: work => transaction(tx => work({
      ...tx,
      async busy(ids, from, to, now, exclude) {
        requireThat(pending.has(exclude), 'invalid_targets')
        const rows = await journal.busy(ids, from, to, now, pending)
        return preview ? rows.concat(await tx.busy(ids, from, to, now)) : rows
      },
      async save(claim) {
        await tx.save(claim)
        if (!preview) pending.delete(claim.id)
      },
    })),
  }
}
