import { checkReplay, effectiveStatus } from '@akariworks/reserve/storage'
import type { BookingView, Engine, Receipt } from '@akariworks/reserve-contracts'
import type {
  CancellationPreview, SeriesApi, SeriesCreated, SeriesMovePreview, SeriesRevision, SeriesRule, SeriesView,
} from '@akariworks/reserve-contracts/series'
import type { Edit, executeSeries, SeriesJournal } from './adapter.js'
import { randomUUID } from 'node:crypto'
import { seriesCreateFields, seriesOperations } from '@akariworks/reserve-contracts/series'
import { fields, id, instant, normalizePlan, requireThat, ReservationError } from '@akariworks/reserve-contracts'
import {
  createSeriesPlanner, earliestStart, meetsNotice, prepareSeriesRequest, shiftPlan,
} from '@akariworks/reserve/series-support'
import { moveResolver, moveOperation, normalizeShift } from './recurrence-move.js'
import { chooseCommonAssignee, previewWithReader, seriesAssignment } from './recurrence-availability.js'
import { creationIssue } from './series-planner.js'
import { expandSeries, normalizeRule } from './recurrence-preview.js'

type Context = Parameters<typeof executeSeries>[0]
type Request = ReturnType<typeof prepareSeriesRequest> & Pick<Context, 'transaction'>
type Input<K extends keyof SeriesApi> = Parameters<SeriesApi[K]>[0]
type Result<K extends keyof SeriesApi> = Awaited<ReturnType<SeriesApi[K]>>
type Target = CancellationPreview['command']['targets'][number]
type Move = SeriesMovePreview['command']['targets'][number] & { id: string; start: number; destination: number }
type Loaded = Awaited<ReturnType<typeof loadSeries>>

function validateInput<K extends keyof SeriesApi>(name: K, input: Input<K>) {
  seriesOperations.find(route => route.name === name)!.validate(input)
}

export function seriesContext(options: Context): Request {
  id(options.scope)
  return { transaction: options.transaction.bind(options), ...prepareSeriesRequest(options) }
}

export async function preview(ctx: Request, input: Input<'preview'>): ReturnType<SeriesApi['preview']> {
  validateInput('preview', input)
  return ctx.transaction(true, ({ store }) => previewWithReader(ctx.options, input, store))
}

export async function createSeries(ctx: Request, input: Input<'create'>): ReturnType<SeriesApi['create']> {
  const { transaction, timezone, offering, api, clock } = ctx
  // Native creation checks the key before nested rule fields. HTTP checks both field sets first.
  fields(input, seriesCreateFields)
  const key = id(input.key)
  const rule = normalizeRule(input.rule)
  const plan = normalizePlan(input.plan)
  const assignment = seriesAssignment(input, plan)
  const intent = { rule, plan, offering, timezone, ...assignment }

  return transaction(false, async journal => {
    const { store } = journal
    requireThat(store?.joined === true, 'joined_storage_required', 503)
    const previous = checkReplay(await journal.creation(key, intent), row => row.matches)
    if (previous) return previous.receipt

    // Replays use the stored instants even if time zone data changed.
    const slots = expandSeries(rule)
    const common = assignment.sameAssignee
      ? await chooseCommonAssignee(store, createSeriesPlanner(ctx.options()), { plan, ...assignment }, slots, true)
      : undefined
    if (common?.reason === 'pending_expired') {
      const row = common.occurrences.find(item => !item.available && item.reason === 'pending_expired')
      throw Object.assign(new ReservationError('past', 409), { occurrence: row?.index })
    }
    if (common) requireThat(common.available, common.reason, 409)
    const { bookings } = api(store)
    const seriesId = randomUUID()
    const occurrences: SeriesCreated['occurrences'] = []
    for (const slot of slots) {
      try {
        const selected = common?.occurrences[occurrences.length]
        requireThat(!common || selected?.available, 'no_common_assignee', 409)
        const receipt = await bookings.create({
          key: 'series-' + seriesId + '-' + slot.index,
          plan: selected?.available ? selected.plan : shiftPlan(plan, slot.startTime),
          ...(!common && assignment.autoAssign ? { autoAssign: assignment.autoAssign } : {}),
        })
        occurrences.push({ ...slot, receipt })
      } catch (error) {
        if (error instanceof ReservationError) Object.assign(error, { occurrence: slot.index })
        throw error
      }
    }
    const result: SeriesCreated = { seriesId, revision: 1, occurrences }
    if (common) result.assignee = common.assignee
    await journal.saveCreation(key, intent, result)
    // Later waits can invalidate an earlier visit. Match the engine's exact
    // start boundary and check after the journal write, before returning.
    const now = clock()
    requireThat(Number.isSafeInteger(now), 'invalid_clock')
    const { pendingUntil } = ctx.options()
    for (const { index, startTime, receipt } of occurrences) {
      // Keep the existing public creation error for both elapsed deadlines.
      if (creationIssue(startTime, receipt.expiresAt, now, pendingUntil)) {
        const error = new ReservationError('past', 409)
        Object.assign(error, { occurrence: index })
        throw error
      }
    }
    return result
  })
}

function validateSeriesId(seriesId: string) {
  requireThat(typeof seriesId === 'string' &&
    /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(seriesId), 'invalid_series_id')
}

function validateIndex(index: number) {
  requireThat(Number.isInteger(index) && index >= 0 && index < 100, 'invalid_index')
}

async function loadSeries(journal: Pick<SeriesJournal, 'load'>, seriesId: string, offering: string | undefined, lock: boolean) {
  const series = await journal.load(seriesId, lock)
  requireThat(series, 'not_found', 404)
  // The adapter stores the creation intent as an opaque object.
  const intent = series.intent as { rule: SeriesRule; autoAssign?: string; offering?: string }
  requireThat(intent.offering === offering, 'not_found', 404)
  return { ...series, intent }
}

export async function getSeries(ctx: Request, input: Input<'get'>): ReturnType<SeriesApi['get']> {
  validateInput('get', input)
  return readSeries(ctx, input.seriesId)
}

function readSeries(ctx: Request, seriesId: string, fromIndex = 0) {
  validateSeriesId(seriesId)
  validateIndex(fromIndex)
  return ctx.transaction(true, async journal => {
    const series = await loadSeries(journal, seriesId, ctx.offering, false)
    const { bookings } = ctx.api(journal.store)
    return seriesView(series, bookings, fromIndex)
  })
}

async function seriesView({ intent, receipt, revision, baseline }: Loaded, bookings: Engine['bookings'], fromIndex: number): Promise<SeriesView> {
  requireThat(fromIndex < intent.rule.count, 'invalid_index')
  const occurrences = []
  for (const { index, day, startTime, receipt: original } of receipt.occurrences) {
    if (index < fromIndex) continue
    const booking = await bookings.get({ id: original.id })
    const exception = isException(baseline.get(index) ?? original, booking)
    occurrences.push({ index, day, originalStartTime: startTime, booking, exception })
  }
  return { seriesId: receipt.seriesId, revision, rule: intent.rule, occurrences }
}

export async function changeOccurrence(ctx: Request, input: Input<'changeOccurrence'>): ReturnType<SeriesApi['changeOccurrence']> {
  validateInput('changeOccurrence', input)
  const { seriesId, index, revision, bookingRevision, action } = input
  const key = id(input.key)
  validateIndex(index)
  requireThat([revision, bookingRevision].every(v => Number.isSafeInteger(v) && v > 0), 'invalid_revision')
  requireThat(action === 'reschedule' || (action === 'cancel' && input.startTime === undefined), 'invalid_action')
  const startTime = action === 'reschedule' ? instant(input.startTime) : undefined
  const intent = { index, revision, bookingRevision, action, startTime, timezone: ctx.timezone, offering: ctx.offering }

  return editSeries(ctx, seriesId, key, intent, async (series, bookings, next) => {
    const slot = series.receipt.occurrences.find(row => row.index === index)
    requireThat(slot, 'not_found', 404)
    const command = { id: slot.receipt.id, revision: bookingRevision, key: randomUUID() }
    const receipt = startTime === undefined
      ? await bookings.cancel(command)
      : await bookings.reschedule({ ...command, startTime })
    const change = { index, receipt }
    return { result: { ...next, ...change },
      verify: receipt.expiresAt === null ? undefined : () => requireLiveMoves([change], ctx.clock()) }
  })
}

async function editSeries<T extends Edit>(
  ctx: Request, seriesId: string, key: string, intent: { revision: number; targets?: Target[] },
  apply: (series: Loaded, bookings: Engine['bookings'], next: SeriesRevision, journal: Pick<SeriesJournal, 'store' | 'busy'>) =>
    Promise<{ result: T; verify?: () => void }>,
): Promise<T> {
  validateSeriesId(seriesId)
  return ctx.transaction(false, async journal => {
    const { store } = journal
    requireThat(store?.joined === true, 'joined_storage_required', 503)
    const series = await loadSeries(journal, seriesId, ctx.offering, true)
    const previous = checkReplay(await journal.change(seriesId, key, intent), row => row.matches)
    if (previous) {
      // A matching intent includes the action that selected this result type.
      return previous.receipt as T
    }
    requireThat(series.revision === intent.revision, 'stale_revision', 409)
    const { bookings } = ctx.api(store)
    // Different visits may have different staff. Lock the union once in
    // catalog order so two batches cannot acquire the same team in reverse.
    if (series.intent.autoAssign && intent.targets?.length) {
      const indices = new Set(intent.targets.map(target => target.index))
      const ids = series.receipt.occurrences.filter(slot => indices.has(slot.index)).map(slot => slot.receipt.id)
      await store.transaction(async tx => {
        await tx.lockKey('owner', ctx.actor)
        await tx.lock(await journal.resources(ids), [])
      })
    }
    const next = { seriesId, revision: series.revision + 1 }
    const { result, verify } = await apply(series, bookings, next, { store, busy: (...args) => journal.busy(...args) })
    await journal.saveChange(seriesId, key, intent, result)
    verify?.()
    return result
  })
}

// For a newly created pending visit the only non-edit transition is confirmation.
// Preserve even a visit moved away and back to the original time.
function isException(original: Receipt, booking: BookingView) {
  const confirmation = original.status === 'pending' && booking.status === 'confirmed' ? 1 : 0
  return booking.revision > original.revision + confirmation
}

function eligibleStart(booking: BookingView, exception: boolean, now: number) {
  requireThat(Number.isSafeInteger(now), 'invalid_clock')
  if (booking.status === 'cancelled' || booking.status === 'expired') return booking.status
  if (exception) return 'exception'
  requireThat(booking.plan?.steps.length, 'plan_required', 409)
  // Step order is part of the command intent, not necessarily chronological.
  const start = earliestStart(booking.plan.steps)
  requireThat(Number.isFinite(start), 'plan_required', 409)
  return start <= now ? 'started' : start
}

export async function previewCancellation(ctx: Request, input: Input<'previewCancellation'>): ReturnType<SeriesApi['previewCancellation']> {
  validateInput('previewCancellation', input)
  const { seriesId, fromIndex = 0 } = input
  const series = await readSeries(ctx, seriesId, fromIndex)
  const { targets, skipped } = selectRange(series, ctx.clock())
  return { command: { seriesId, revision: series.revision, fromIndex, targets }, skipped }
}

function selectRange(series: SeriesView, now: number, shift?: ReturnType<typeof normalizeShift>) {
  const { rule } = series
  const resolve = shift && moveResolver(rule.timeZone, shift, now)
  const targets: Target[] = []
  const skipped: CancellationPreview['skipped'] = []
  const moves: Move[] = []
  for (const { index, booking, exception } of series.occurrences) {
    const start = eligibleStart(booking, exception, now)
    if (typeof start === 'string') {
      skipped.push({ index, reason: start })
      continue
    }
    const target = { index, revision: booking.revision }
    if (!resolve) targets.push(target)
    else {
      const move = resolve(start, index)
      if (move) moves.push({ ...target, id: booking.id, ...move })
      else skipped.push({ index, reason: 'unchanged' })
    }
  }
  return { targets, skipped, moves }
}

function batchCommand(input: Input<'cancel' | 'reschedule'>, moving: boolean) {
  validateInput(moving ? 'reschedule' : 'cancel', input)
  const { seriesId, revision, fromIndex = 0 } = input
  const key = id(input.key)
  requireThat(Number.isSafeInteger(revision) && revision > 0, 'invalid_revision')
  validateIndex(fromIndex)
  requireThat(Array.isArray(input.targets) && input.targets.length <= 100, 'invalid_targets')
  const targets = Array.from(input.targets, (row: Target & { startTime?: string }) => {
    fields(row, moving ? ['index', 'revision', 'startTime'] : ['index', 'revision'])
    requireThat(Number.isInteger(row.index) && row.index >= fromIndex && row.index < 100 &&
      Number.isSafeInteger(row.revision) && row.revision > 0, 'invalid_targets')
    const target = { index: row.index, revision: row.revision }
    return moving ? { ...target, startTime: instant(row.startTime) } : target
  })
  return { seriesId, key, revision, fromIndex, targets }
}

function deadlineIssue(now: number, minutes: number, source: number, destination = Infinity) {
  requireThat(Number.isSafeInteger(now), 'invalid_clock')
  if (source <= now || destination <= now) return 'stale_revision'
  if (!meetsNotice(source, now, minutes)) return 'notice_required'
}

type Changes = Result<'cancel'>['occurrences']

function requireLiveMoves(moves: Changes, now: number) {
  const expired = moves.find(({ receipt }) => effectiveStatus(receipt, now) === 'expired')
  if (expired) throw Object.assign(new ReservationError('pending_expired', 409), { occurrence: expired.index })
}

// Re-evaluate the earliest source and destination after the last write.
// A replay returns its committed receipt without applying today's deadlines.
function batchDeadline(ctx: Request, action: 'cancel' | 'reschedule', earliest: number,
  destination = Infinity, moves: Changes = []) {
  const settings = ctx.options()
  const minutes = action === 'cancel' ? settings.cancellationNoticeMinutes : settings.rescheduleNoticeMinutes
  return () => {
    const now = ctx.clock()
    const reason = deadlineIssue(now, minutes, earliest, destination)
    requireThat(!reason, reason, 409)
    requireLiveMoves(moves, now)
  }
}

export async function cancelSeries(ctx: Request, input: Input<'cancel'>): ReturnType<SeriesApi['cancel']> {
  const { seriesId, key, revision, fromIndex, targets } = batchCommand(input, false)
  const intent = { action: 'cancelSeries', revision, fromIndex, targets, timezone: ctx.timezone, offering: ctx.offering }
  return editSeries(ctx, seriesId, key, intent, async (series, bookings, next) => {
    requireThat(fromIndex < series.intent.rule.count, 'invalid_index')
    const occurrences: Changes = []
    let earliest = Infinity
    for (const { index, receipt: original } of series.receipt.occurrences) {
      if (index < fromIndex) continue
      try {
        const booking = await bookings.get({ id: original.id })
        const target = targets[occurrences.length]
        const start = eligibleStart(booking, isException(series.baseline.get(index) ?? original, booking), ctx.clock())
        if (typeof start === 'string') {
          requireThat(target?.index !== index, 'stale_revision', 409)
          continue
        }
        requireThat(target?.index === index && target.revision === booking.revision, 'stale_revision', 409)
        const receipt = await bookings.cancel({ id: booking.id, revision: booking.revision, key: randomUUID() })
        earliest = Math.min(earliest, start)
        occurrences.push({ index, receipt })
      } catch (error) {
        if (error instanceof ReservationError) Object.assign(error, { occurrence: index })
        throw error
      }
    }
    requireThat(occurrences.length === targets.length, 'stale_revision', 409)
    requireThat(occurrences.length > 0, 'no_eligible_occurrences', 409)
    return { result: { ...next, occurrences }, verify: batchDeadline(ctx, 'cancel', earliest) }
  })
}

export async function previewSeriesMove(ctx: Request, input: Input<'previewMove'>): ReturnType<SeriesApi['previewMove']> {
  validateInput('previewMove', input)
  const { seriesId, fromIndex = 0 } = input
  const shift = normalizeShift(input.shift)
  validateSeriesId(seriesId)
  validateIndex(fromIndex)
  const settings = ctx.options()
  return ctx.transaction(true, async journal => {
    const series = await loadSeries(journal, seriesId, ctx.offering, false)
    const view = await seriesView(series, ctx.api(journal.store).bookings, fromIndex)
    const { moves, skipped } = selectRange(view, ctx.clock(), shift)
    const targets = moves.map(({ index, revision, startTime }) => ({ index, revision, startTime }))
    const command = { seriesId, revision: view.revision, fromIndex, targets, shift }
    const preview = moveOperation(ctx, journal, moves, settings)
    const proposals = []
    for (const { id, revision, startTime, index } of moves) {
      try {
        const state = await preview({ id, revision, startTime })
        proposals.push({ id, revision, ...state })
      } catch (error) {
        if (!(error instanceof ReservationError)) throw error
        if (error.status >= 500) throw Object.assign(error, { occurrence: index })
        proposals.push(error.code)
      }
    }
    // Preserve earlier conflicts when later waits cross a deadline.
    const finished = ctx.clock()
    const occurrences: SeriesMovePreview['occurrences'] = proposals.map((proposal, i) => {
      const { index, startTime, start, destination } = moves[i]
      const reason = typeof proposal === 'string' ? proposal :
        deadlineIssue(finished, settings.rescheduleNoticeMinutes, start, destination) ??
        (effectiveStatus(proposal, finished) === 'expired' ? 'pending_expired' : undefined)
      return reason ? { index, startTime, available: false, reason } : { index, startTime, available: true }
    })
    const available = occurrences.length > 0 && occurrences.every(row => row.available)
    return { command, skipped, available, occurrences }
  })
}

export async function rescheduleSeries(ctx: Request, input: Input<'reschedule'>): ReturnType<SeriesApi['reschedule']> {
  const { seriesId, key, revision, fromIndex, targets } = batchCommand(input, true)
  const shift = normalizeShift(input.shift)
  const intent = { action: 'rescheduleSeries', revision, fromIndex, shift, targets,
    timezone: ctx.timezone, offering: ctx.offering }
  return editSeries(ctx, seriesId, key, intent, async (series, bookings, next, journal) => {
    const view = await seriesView(series, bookings, fromIndex)
    const { moves } = selectRange(view, ctx.clock(), shift)
    requireThat(moves.length === targets.length && moves.every(({ index, revision, startTime }, i) => {
      const target = targets[i]
      return target.index === index && target.revision === revision &&
        'startTime' in target && target.startTime === startTime
    }), 'stale_revision', 409)
    requireThat(moves.length, 'no_eligible_occurrences', 409)
    const move = moveOperation(ctx, journal, moves)
    const occurrences: Result<'reschedule'>['occurrences'] = []
    for (const { id, revision, startTime, index } of moves) {
      try {
        const receipt = await move({ id, revision, startTime })
        occurrences.push({ index, startTime, receipt })
      } catch (error) {
        if (error instanceof ReservationError) Object.assign(error, { occurrence: index })
        throw error
      }
    }
    const earliest = Math.min(...moves.map(move => move.start))
    const destination = Math.min(...moves.map(move => move.destination))
    return { result: { ...next, occurrences }, verify: batchDeadline(ctx, 'reschedule', earliest, destination, occurrences) }
  })
}
