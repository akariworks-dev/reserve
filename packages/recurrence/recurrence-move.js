import { previewCatalog } from './catalog.js'
import { randomUUID } from 'node:crypto'
// Named-resource prototype. Never hide allocations outside the validated batch.
import { fields, requireThat } from '@akariworks/reserve-contracts'
import { proposals } from './proposals.js'
import { addDaysToDayKey, createMovePreview, getDayKeyInTimezone } from '@akariworks/reserve/series-support'
import { localStartResolver } from './recurrence-preview.js'

export function normalizeShift(input) {
  fields(input, ['days', 'time', 'fold'])
  const { days = 0, time, fold = 'earlier' } = input
  requireThat(Number.isInteger(days) && Math.abs(days) <= 365, 'invalid_days')
  requireThat(typeof time === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time), 'invalid_time')
  requireThat(['earlier', 'later'].includes(fold), 'invalid_fold')
  return { days, time, fold }
}

export function moveResolver(timeZone, shift, now) {
  const resolve = localStartResolver(timeZone, shift.time, shift.fold)
  return (booking, index) => {
    const start = Math.min(...booking.plan.steps.map(step => Date.parse(step.startTime)))
    const day = getDayKeyInTimezone(new Date(start), timeZone)
    const startTime = resolve(addDaysToDayKey(day, shift.days), index)
    const destination = Date.parse(startTime)
    if (destination === start) return
    requireThat(destination > now, 'past_start', 409)
    return { start, startTime }
  }
}

// Preview excludes every original allocation and stages successful proposals.
// During commit SQL takes over each moved visit as soon as its save succeeds.
export function moveOperation(ctx, journal, moves, preview) {
  const { store } = journal
  const pending = new Set(moves.map(move => move.id))
  const overlay = preview && proposals()
  async function busy(ids, from, to, now, exclude) {
    requireThat(pending.has(exclude), 'invalid_targets')
    const rows = await journal.busy(ids, from, to, now, pending)
    return overlay ? rows.concat(await overlay.busy(ids, from, to, now)) : rows
  }
  if (preview) {
    const propose = createMovePreview({
      ...previewCatalog(store), busy, joined: store.joined,
      claim: id => store.claim(id),
      ownerClaims: (actor, now) => store.ownerClaims(actor, now),
    }, preview, ctx.observe)
    return async input => {
      const proposal = await propose(input)
      overlay.add(proposal)
      return { status: proposal.status, expiresAt: proposal.expiresAt }
    }
  }
  const { bookings } = ctx.api({
    ...store,
    transaction: work => store.transaction(tx => work({
      ...tx, busy,
      async save(claim) {
        await tx.save(claim)
        pending.delete(claim.id)
      },
    })),
  })
  return input => bookings.reschedule({ ...input, key: randomUUID() })
}
