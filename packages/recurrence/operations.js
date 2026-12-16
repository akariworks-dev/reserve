import { randomUUID } from 'node:crypto'
import { createReserveFactory, effectiveStatus } from '@akariworks/reserve'
import { fields, id, instant, normalizePlan, requireThat, ReservationError } from '@akariworks/reserve-contracts'
import { configure, shiftPlan } from '@akariworks/reserve/series-support'
import { moveResolver, moveOperation, normalizeShift } from './recurrence-move.js'
import { chooseCommonAssignee, seriesAssignment, seriesOptions } from './recurrence-availability.js'
import { previewSeries } from './recurrence-preview.js'

function seriesContext({
  transaction, scope, actor, timezone = 'UTC', providers = [], offering,
  rules, plugins, policies, transitionPolicies, definitions, outbox, observe, clock = Date.now,
}) {
  const bind = createReserveFactory({ rules, plugins, policies, transitionPolicies, definitions, outbox, observe, clock })
  const context = { scope: id(scope), principal: id(actor), timezone, providers, offering }
  return { transaction, scope, actor, timezone, offering, clock, observe, api: store => bind(() => store).forRequest(context) }
}

export async function createSeries(options, input) {
  const context = { ...options }
  const { transaction, timezone, offering, api, clock } = seriesContext(context)
  fields(input, ['key', 'rule', 'plan', 'autoAssign', 'sameAssignee'])
  const key = id(input.key)
  fields(input.rule, ['first', 'time', 'timeZone', 'frequency', 'count', 'interval', 'fold', 'exclude'])
  const { interval = 1, fold = 'earlier', exclude = [] } = input.rule
  requireThat(Array.isArray(exclude) && exclude.length < 100 &&
    exclude.every(day => typeof day === 'string'), 'invalid_exclusions')
  const rule = { ...input.rule, interval, fold, exclude: [...exclude].sort() }
  const plan = normalizePlan(input.plan)
  const assignment = seriesAssignment(input, plan)
  const intent = { rule, plan, offering, timezone, ...assignment }

  return transaction(false, async journal => {
    const { store } = journal
    const previous = await journal.creation(key, intent)
    if (previous) {
      requireThat(previous.matches, 'key_reused', 409)
      return previous.receipt
    }

    // Replays use the stored instants even if time zone data changed.
    const slots = previewSeries(rule)
    const common = assignment.sameAssignee
      ? await chooseCommonAssignee({ ...context, storage: store }, intent, slots)
      : undefined
    if (common) requireThat(common.available, common.reason, 409)
    const { bookings } = api(store)
    const seriesId = randomUUID()
    const occurrences = []
    for (const slot of slots) {
      try {
        const receipt = await bookings.create({
          key: 'series-' + seriesId + '-' + slot.index,
          plan: common ? common.occurrences[occurrences.length].plan : shiftPlan(plan, slot.startTime),
          ...(!common && assignment.autoAssign ? { autoAssign: assignment.autoAssign } : {}),
        })
        occurrences.push({ ...slot, receipt })
      } catch (error) {
        if (error instanceof ReservationError) error.occurrence = slot.index
        throw error
      }
    }
    const result = { seriesId, revision: 1, occurrences }
    if (common) result.assignee = common.assignee
    await journal.saveCreation(key, intent, result)
    // Later waits can invalidate an earlier visit. Match the engine's exact
    // start boundary and check after the journal write, before returning.
    const now = clock()
    requireThat(Number.isSafeInteger(now), 'invalid_clock')
    for (const { index, startTime, receipt } of occurrences) {
      if (Date.parse(startTime) < now || effectiveStatus(receipt, now) === 'expired') {
        const error = new ReservationError('past', 409)
        error.occurrence = index
        throw error
      }
    }
    return result
  })
}

async function loadSeries(journal, seriesId, offering, lock) {
  requireThat(typeof seriesId === 'string' &&
    /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(seriesId), 'invalid_series_id')
  const series = await journal.load(seriesId, lock)
  requireThat(series && series.intent.offering === offering, 'not_found', 404)
  return series
}

export async function getSeries(options, { seriesId }) {
  const ctx = seriesContext(options)
  return ctx.transaction(true, async journal => {
    const series = await loadSeries(journal, seriesId, ctx.offering, false)
    const { bookings } = ctx.api(journal.store)
    return seriesView(series, bookings)
  })
}

async function seriesView({ intent, receipt, revision, baseline }, bookings) {
  const occurrences = []
  for (const { index, day, startTime, receipt: original } of receipt.occurrences) {
    const booking = await bookings.get({ id: original.id })
    const exception = isException(baseline.get(index) ?? original, booking)
    occurrences.push({ index, day, originalStartTime: startTime, booking, exception })
  }
  return { seriesId: receipt.seriesId, revision, rule: intent.rule, occurrences }
}

export async function changeOccurrence(options, input) {
  fields(input, ['seriesId', 'key', 'index', 'revision', 'bookingRevision', 'action', 'startTime'])
  const { seriesId, index, revision, bookingRevision, action } = input
  const key = id(input.key)
  requireThat(Number.isInteger(index) && index >= 0 && index < 100, 'invalid_index')
  requireThat([revision, bookingRevision].every(v => Number.isSafeInteger(v) && v > 0), 'invalid_revision')
  requireThat(action === 'reschedule' || (action === 'cancel' && input.startTime === undefined), 'invalid_action')
  const startTime = action === 'reschedule' ? instant(input.startTime) : undefined
  const ctx = seriesContext(options)
  const intent = { index, revision, bookingRevision, action, startTime, timezone: ctx.timezone, offering: ctx.offering }

  return editSeries(ctx, seriesId, key, intent, async (series, bookings) => {
    const slot = series.receipt.occurrences.find(row => row.index === index)
    requireThat(slot, 'not_found', 404)
    const command = { id: slot.receipt.id, revision: bookingRevision, key: randomUUID() }
    const receipt = action === 'cancel'
      ? await bookings.cancel(command)
      : await bookings.reschedule({ ...command, startTime })
    const change = { index, receipt }
    if (receipt.expiresAt === null) return change
    return { ...change, verify: () => requireLiveMoves([change], ctx.clock()) }
  })
}

async function editSeries(ctx, seriesId, key, intent, apply) {
  return ctx.transaction(false, async journal => {
    const series = await loadSeries(journal, seriesId, ctx.offering, true)
    const previous = await journal.change(seriesId, key, intent)
    if (previous) {
      requireThat(previous.matches, 'key_reused', 409)
      return previous.receipt
    }
    requireThat(series.revision === intent.revision, 'stale_revision', 409)
    const store = journal.store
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
    const { verify, ...changes } = await apply(series, bookings, journal)
    const result = { seriesId, revision: series.revision + 1, ...changes }
    await journal.saveChange(seriesId, key, intent, result)
    verify?.()
    return result
  })
}

// For a newly created pending visit the only non-edit transition is confirmation.
// Preserve even a visit moved away and back to the original time.
function isException(original, booking) {
  const confirmation = original.status === 'pending' && booking.status === 'confirmed' ? 1 : 0
  return booking.revision > original.revision + confirmation
}

function skipReason(booking, exception, now) {
  requireThat(Number.isSafeInteger(now), 'invalid_clock')
  if (booking.status === 'cancelled' || booking.status === 'expired') return booking.status
  if (exception) return 'exception'
  requireThat(booking.plan?.steps.length, 'plan_required', 409)
  if (booking.plan.steps.some(step => Date.parse(step.startTime) <= now)) return 'started'
}

export async function previewCancellation(options, { seriesId, fromIndex = 0 }) {
  const series = await getSeries(options, { seriesId })
  const { command, skipped } = selectRange(series, fromIndex, (options.clock ?? Date.now)())
  return { command, skipped }
}

function selectRange(series, fromIndex, now, shift) {
  const { seriesId, revision, rule } = series
  requireThat(Number.isInteger(fromIndex) && fromIndex >= 0 && fromIndex < rule.count, 'invalid_index')
  const resolve = shift && moveResolver(rule.timeZone, shift, now)
  const targets = []
  const skipped = []
  const moves = []
  for (const { index, booking, exception } of series.occurrences) {
    if (index < fromIndex) continue
    const reason = skipReason(booking, exception, now)
    const move = !reason && resolve?.(booking, index)
    if (reason || (resolve && !move)) {
      skipped.push({ index, reason: reason ?? 'unchanged' })
      continue
    }
    const target = { index, revision: booking.revision }
    if (move) {
      target.startTime = move.startTime
      moves.push({ ...target, id: booking.id, start: move.start })
    }
    targets.push(target)
  }
  return { command: { seriesId, revision, fromIndex, targets, ...(shift && { shift }) }, skipped, moves }
}

function batchCommand(input, moving) {
  const keys = ['seriesId', 'key', 'revision', 'fromIndex', 'targets']
  fields(input, moving ? [...keys, 'shift'] : keys)
  const { seriesId, revision, fromIndex = 0 } = input
  const key = id(input.key)
  requireThat(Number.isSafeInteger(revision) && revision > 0, 'invalid_revision')
  requireThat(Number.isInteger(fromIndex) && fromIndex >= 0 && fromIndex < 100, 'invalid_index')
  requireThat(Array.isArray(input.targets) && input.targets.length <= 100, 'invalid_targets')
  const targets = Array.from(input.targets, row => {
    fields(row, moving ? ['index', 'revision', 'startTime'] : ['index', 'revision'])
    requireThat(Number.isInteger(row.index) && row.index >= fromIndex && row.index < 100 &&
      Number.isSafeInteger(row.revision) && row.revision > 0, 'invalid_targets')
    const target = { index: row.index, revision: row.revision }
    if (moving) target.startTime = instant(row.startTime)
    return target
  })
  return { seriesId, key, revision, fromIndex, targets }
}

function batchNotice(options, action) {
  const { settings } = configure({ rules: options.rules, plugins: options.plugins })
  return action === 'cancel' ? settings.cancellationNoticeMinutes : settings.rescheduleNoticeMinutes
}

function deadlineIssue(now, minutes, source, destination = Infinity) {
  requireThat(Number.isSafeInteger(now), 'invalid_clock')
  if (source <= now || destination <= now) return 'stale_revision'
  if (source - now < minutes * 60000) return 'notice_required'
}

function requireLiveMoves(moves, now) {
  const expired = moves.find(({ receipt }) => effectiveStatus(receipt, now) === 'expired')
  if (expired) throw Object.assign(new ReservationError('pending_expired', 409), { occurrence: expired.index })
}

// Re-evaluate the earliest source and destination after the last write.
// A replay returns its committed receipt without applying today's deadlines.
function batchDeadline(ctx, options, action, earliest, destination, moves = []) {
  const minutes = batchNotice(options, action)
  return () => {
    const now = ctx.clock()
    const reason = deadlineIssue(now, minutes, earliest, destination)
    requireThat(!reason, reason, 409)
    requireLiveMoves(moves, now)
  }
}

export async function cancelSeries(options, input) {
  const { seriesId, key, revision, fromIndex, targets } = batchCommand(input, false)
  const ctx = seriesContext(options)
  const intent = { action: 'cancelSeries', revision, fromIndex, targets, timezone: ctx.timezone, offering: ctx.offering }
  return editSeries(ctx, seriesId, key, intent, async (series, bookings) => {
    requireThat(fromIndex < series.intent.rule.count, 'invalid_index')
    const occurrences = []
    let earliest = Infinity
    for (const { index, receipt: original } of series.receipt.occurrences) {
      if (index < fromIndex) continue
      try {
        const booking = await bookings.get({ id: original.id })
        const target = targets[occurrences.length]
        if (skipReason(booking, isException(series.baseline.get(index) ?? original, booking), ctx.clock())) {
          requireThat(target?.index !== index, 'stale_revision', 409)
          continue
        }
        requireThat(target?.index === index && target.revision === booking.revision, 'stale_revision', 409)
        const receipt = await bookings.cancel({ id: booking.id, revision: booking.revision, key: randomUUID() })
        for (const step of booking.plan.steps) earliest = Math.min(earliest, Date.parse(step.startTime))
        occurrences.push({ index, receipt })
      } catch (error) {
        if (error instanceof ReservationError) error.occurrence = index
        throw error
      }
    }
    requireThat(occurrences.length === targets.length, 'stale_revision', 409)
    requireThat(occurrences.length > 0, 'no_eligible_occurrences', 409)
    return { occurrences, verify: batchDeadline(ctx, options, 'cancel', earliest) }
  })
}

async function runMoves(ctx, journal, moves, preview) {
  const move = moveOperation(ctx, journal, moves, preview)
  const occurrences = []
  for (const { id, revision, startTime, index } of moves) {
    try {
      const receipt = await move({ id, revision, startTime })
      occurrences.push({ index, startTime, receipt })
    } catch (error) {
      if (!(error instanceof ReservationError)) throw error
      error.occurrence = index
      if (!preview || error.status >= 500) throw error
      occurrences.push({ index, startTime, available: false, reason: error.code })
    }
  }
  return occurrences
}

export async function previewSeriesMove(options, input) {
  fields(input, ['seriesId', 'fromIndex', 'shift'])
  const { seriesId, fromIndex = 0 } = input
  const shift = normalizeShift(input.shift)
  const ctx = seriesContext(options)
  const settings = seriesOptions(options)
  return ctx.transaction(true, async journal => {
    const series = await loadSeries(journal, seriesId, ctx.offering, false)
    const view = await seriesView(series, ctx.api(journal.store).bookings)
    const { moves, command, skipped } = selectRange(view, fromIndex, ctx.clock(), shift)
    const occurrences = await runMoves(ctx, journal, moves, settings)
    // runMoves returns one row per move in selection order, including failures.
    // Preserve existing conflicts and only invalidate newly elapsed proposals.
    const minutes = settings.rescheduleNoticeMinutes
    const finished = ctx.clock()
    for (const [i, row] of occurrences.entries()) {
      if (!row.receipt) continue
      const { index, startTime, receipt } = row
      const reason = deadlineIssue(finished, minutes, moves[i].start, Date.parse(startTime)) ??
        (effectiveStatus(receipt, finished) === 'expired' ? 'pending_expired' : undefined)
      occurrences[i] = reason ? { index, startTime, available: false, reason } : { index, startTime, available: true }
    }
    const available = occurrences.length > 0 && occurrences.every(row => row.available)
    return { command, skipped, available, occurrences }
  })
}

export async function rescheduleSeries(options, input) {
  const { seriesId, key, revision, fromIndex, targets } = batchCommand(input, true)
  const shift = normalizeShift(input.shift)
  const ctx = seriesContext(options)
  const intent = { action: 'rescheduleSeries', revision, fromIndex, shift, targets,
    timezone: ctx.timezone, offering: ctx.offering }
  return editSeries(ctx, seriesId, key, intent, async (series, bookings, journal) => {
    const view = await seriesView(series, bookings)
    const { moves, command } = selectRange(view, fromIndex, ctx.clock(), shift)
    requireThat(JSON.stringify(command.targets) === JSON.stringify(targets), 'stale_revision', 409)
    requireThat(moves.length, 'no_eligible_occurrences', 409)
    const occurrences = await runMoves(ctx, journal, moves)
    const earliest = Math.min(...moves.map(move => move.start))
    const destination = Math.min(...moves.map(move => Date.parse(move.startTime)))
    return { occurrences, verify: batchDeadline(ctx, options, 'reschedule', earliest, destination, occurrences) }
  })
}
