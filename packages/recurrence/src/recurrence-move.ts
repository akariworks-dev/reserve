import type { MoveInput, BookingPlan, Receipt } from '@akariworks/reserve-contracts'
import type { SeriesShift } from '@akariworks/reserve-contracts/series'
import type { Reader, Transaction } from '@akariworks/reserve/storage'
import type { prepareSeriesRequest } from '@akariworks/reserve/series-support'
import type { SeriesJournal } from './adapter.js'
import { previewCatalog } from './catalog.js'
import { randomUUID } from 'node:crypto'
import { fields, requireThat } from '@akariworks/reserve-contracts'
import { proposals } from './proposals.js'
import { addDaysToDayKey, createMovePreview, getDayKeyInTimezone } from '@akariworks/reserve/series-support'
import { localStartResolver, validFold, validTime } from './recurrence-preview.js'

export function normalizeShift(input: SeriesShift): Required<SeriesShift> {
  fields(input, ['days', 'time', 'fold'])
  const { days = 0, time, fold = 'earlier' } = input
  requireThat(Number.isInteger(days) && Math.abs(days) <= 365, 'invalid_days')
  requireThat(validTime(time), 'invalid_time')
  requireThat(validFold(fold), 'invalid_fold')
  return { days, time, fold }
}

export function moveResolver(timeZone: string, shift: Required<SeriesShift>, now: number) {
  const resolve = localStartResolver(timeZone, shift.time, shift.fold)
  return (plan: BookingPlan, index: number) => {
    const start = Math.min(...plan.steps.map(step => Date.parse(step.startTime)))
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
type MoveArgs = [
  ctx: ReturnType<typeof prepareSeriesRequest>,
  journal: Pick<SeriesJournal, 'store' | 'busy'>,
  moves: Pick<MoveInput, 'id'>[],
]
type PreviewOptions = Parameters<typeof createMovePreview>[1]

export function moveOperation(...args: MoveArgs): (input: MoveInput) => Promise<Receipt>
export function moveOperation(...args: [...MoveArgs, PreviewOptions]):
  (input: MoveInput) => Promise<Pick<Receipt, 'status' | 'expiresAt'>>
export function moveOperation(...[ctx, journal, moves, preview]: [...MoveArgs, PreviewOptions?]) {
  const { store } = journal
  const pending = new Set(moves.map(move => move.id))
  const overlay = preview && proposals()
  const busy: Reader['busy'] = async (ids, from, to, now, exclude) => {
    requireThat(exclude !== undefined && pending.has(exclude), 'invalid_targets')
    const rows = await journal.busy(ids, from, to, now, pending)
    return overlay ? overlay.merge(rows, ids, from, to, now) : rows
  }
  // Delegate to the original receiver. Sessions can be frozen class instances.
  function reader(source: Reader): Reader {
    return {
      busy,
      claim: id => source.claim(id),
      ownerClaims: (actor, now) => source.ownerClaims(actor, now),
      services: ids => source.services(ids),
      resources: ids => source.resources(ids),
    }
  }
  if (overlay) {
    const propose = createMovePreview({
      ...reader(store), ...previewCatalog(store), joined: store.joined,
    }, preview, ctx.observe)
    return async (input: MoveInput) => {
      const proposal = await propose(input)
      overlay.add(proposal)
      return { status: proposal.status, expiresAt: proposal.expiresAt }
    }
  }
  const { bookings } = ctx.api({
    ...reader(store), joined: store.joined,
    transaction: work => store.transaction(tx => work({
      ...reader(tx),
      lock: (...args) => tx.lock(...args),
      lockKey: (...args) => tx.lockKey(...args),
      lockCommand: (...args) => tx.lockCommand(...args),
      command: (...args) => tx.command(...args),
      record: (...args) => tx.record(...args),
      enqueue: event => tx.enqueue(event),
      appendDeliveries: tx.appendDeliveries?.bind(tx),
      deliveryWithEvent: tx.deliveryWithEvent?.bind(tx),
      queueHead: (...args) => tx.queueHead(...args),
      setDelivery: (...args) => tx.setDelivery(...args),
      dueDeliveries: (...args) => tx.dueDeliveries(...args),
      deadLetters: (...args) => tx.deadLetters(...args),
      outboxStats: (...args) => tx.outboxStats(...args),
      event: id => tx.event(id),
      delivery: key => tx.delivery(key),
      insertCatalog: (kind, row) => tx.insertCatalog(kind, row),
      updateCatalog: (kind, row) => tx.updateCatalog(kind, row),
      replaceSchedules: (...args) => tx.replaceSchedules(...args),
      async save(claim) {
        await tx.save(claim)
        pending.delete(claim.id)
      },
    } satisfies Transaction & Record<keyof Transaction, unknown>)),
  })
  return (input: MoveInput) => bookings.reschedule({ ...input, key: randomUUID() })
}
