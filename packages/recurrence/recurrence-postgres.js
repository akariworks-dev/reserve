// Server-only prototype for recurring bookings. The host authenticates the
// principal, chooses a scope and supplies the same rules as single checkout.
import { randomUUID } from 'node:crypto'
import { createReserveFactory } from '@akariworks/reserve'
import { fields, id, instant, normalizePlan, requireThat, ReservationError } from '@akariworks/reserve-contracts'
import { withPostgresTransaction } from '@akariworks/reserve-postgres'
import { shiftPlan } from '@akariworks/reserve/series-support'
import { moveSchedule, moveStorage, normalizeShift } from './recurrence-move.js'
import { chooseCommonAssignee, seriesAssignment } from './recurrence-availability.js'
import { previewSeries } from './recurrence-preview.js'

export async function installSeries(pool) {
  await pool.query(`
    CREATE SCHEMA IF NOT EXISTS reserve_series;
    CREATE TABLE IF NOT EXISTS reserve_series.creations (
      scope text NOT NULL, principal text NOT NULL, command_key text NOT NULL,
      series_id uuid NOT NULL, intent jsonb NOT NULL, receipt jsonb NOT NULL,
      PRIMARY KEY (scope, principal, command_key), UNIQUE (scope, series_id)
    );
    CREATE TABLE IF NOT EXISTS reserve_series.changes (
      scope text NOT NULL, series_id uuid NOT NULL, command_key text NOT NULL,
      revision integer NOT NULL CHECK (revision > 1),
      intent jsonb NOT NULL, receipt jsonb NOT NULL,
      PRIMARY KEY (scope, series_id, command_key), UNIQUE (scope, series_id, revision),
      FOREIGN KEY (scope, series_id) REFERENCES reserve_series.creations (scope, series_id)
    )`)
}

function seriesContext({
  pool, scope, actor, timezone = 'UTC', providers = [], offering,
  rules, plugins, policies, transitionPolicies, definitions, outbox, clock = Date.now,
}) {
  const bind = createReserveFactory({ rules, plugins, policies, transitionPolicies, definitions, outbox, clock })
  const context = { scope: id(scope), principal: id(actor), timezone, providers, offering }
  return { pool, scope, actor, timezone, offering, clock, api: store => bind(() => store).forRequest(context) }
}

export async function createSeries(options, input) {
  const context = { ...options }
  const { pool, scope, actor, timezone, offering, api } = seriesContext(context)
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

  return withPostgresTransaction(pool, async ({ client, storage }) => {
    const store = storage(scope)
    // Serialize retries before evaluating any current availability.
    await store.transaction(tx => tx.lockKey('series', JSON.stringify([actor, key])))
    const { rows } = await client.query(`
      SELECT intent = $4::jsonb AS matches, receipt FROM reserve_series.creations
      WHERE scope=$1 AND principal=$2 AND command_key=$3`, [scope, actor, key, intent])
    if (rows.length) {
      requireThat(rows[0].matches, 'key_reused', 409)
      return rows[0].receipt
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
    await client.query(`
      INSERT INTO reserve_series.creations (scope, principal, command_key, series_id, intent, receipt)
      VALUES ($1,$2,$3,$4,$5,$6)`, [scope, actor, key, seriesId, intent, result])
    return result
  })
}

async function loadSeries(client, { scope, actor }, seriesId, lock) {
  requireThat(typeof seriesId === 'string' &&
    /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(seriesId), 'invalid_series_id')
  const params = [scope, seriesId]
  const { rows } = await client.query(`
    SELECT intent, receipt FROM reserve_series.creations
    WHERE scope=$1 AND series_id=$2 AND principal=$3` + (lock ? ' FOR UPDATE' : ''), [...params, actor])
  requireThat(rows.length, 'not_found', 404)
  // Under READ COMMITTED this must be a new statement after acquiring the lock.
  const current = await client.query(`
    SELECT COALESCE(max(revision), 1) AS revision FROM reserve_series.changes
    WHERE scope=$1 AND series_id=$2`, params)
  // A bulk move establishes a new baseline. Individual edits never replace it.
  const moved = await client.query(`
    SELECT DISTINCT ON (item->>'index') item
    FROM reserve_series.changes CROSS JOIN LATERAL jsonb_array_elements(receipt->'occurrences') item
    WHERE scope=$1 AND series_id=$2 AND intent->>'action'='rescheduleSeries'
    ORDER BY item->>'index', revision DESC`, params)
  const baseline = new Map(moved.rows.map(({ item }) => [item.index, item.receipt]))
  return { ...rows[0], revision: current.rows[0].revision, baseline }
}

export async function getSeries(options, { seriesId }) {
  const ctx = seriesContext(options)
  return withPostgresTransaction(ctx.pool, async ({ client, storage }) => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY')
    const series = await loadSeries(client, ctx, seriesId, false)
    const { bookings } = ctx.api(storage(ctx.scope))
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
    return { index, receipt }
  })
}

async function editSeries(ctx, seriesId, key, intent, apply) {
  return withPostgresTransaction(ctx.pool, async ({ client, storage }) => {
    const series = await loadSeries(client, ctx, seriesId, true)
    const params = [ctx.scope, seriesId, key, intent]
    const { rows } = await client.query(`
      SELECT intent = $4::jsonb AS matches, receipt FROM reserve_series.changes
      WHERE scope=$1 AND series_id=$2 AND command_key=$3`, params)
    if (rows.length) {
      requireThat(rows[0].matches, 'key_reused', 409)
      return rows[0].receipt
    }
    requireThat(series.revision === intent.revision, 'stale_revision', 409)
    const store = storage(ctx.scope)
    const { bookings } = ctx.api(store)
    // Different visits may have different staff. Lock the union once in
    // catalog order so two batches cannot acquire the same team in reverse.
    if (series.intent.autoAssign && intent.targets?.length) {
      const indices = new Set(intent.targets.map(target => target.index))
      const ids = series.receipt.occurrences.filter(slot => indices.has(slot.index)).map(slot => slot.receipt.id)
      await store.transaction(async tx => {
        await tx.lockKey('owner', ctx.actor)
        const { rows } = await client.query(`
          SELECT DISTINCT resource FROM reserve_core.allocations
          WHERE scope=$1 AND claim=ANY($2::text[])`, [ctx.scope, ids])
        await tx.lock(rows.map(row => row.resource), [])
      })
    }
    const changes = await apply(series, bookings, client, store)
    const result = { seriesId, revision: series.revision + 1, ...changes }
    await client.query(`
      INSERT INTO reserve_series.changes (scope, series_id, command_key, intent, revision, receipt)
      VALUES ($1,$2,$3,$4,$5,$6)`, [...params, result.revision, result])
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
  return selectRange(series, fromIndex, (options.clock ?? Date.now)())
}

function selectRange(series, fromIndex, now) {
  const { seriesId } = series
  requireThat(Number.isInteger(fromIndex) && fromIndex >= 0 && fromIndex < series.rule.count, 'invalid_index')
  const targets = []
  const skipped = []
  for (const { index, booking, exception } of series.occurrences) {
    if (index < fromIndex) continue
    const reason = skipReason(booking, exception, now)
    if (reason) skipped.push({ index, reason })
    else targets.push({ index, revision: booking.revision })
  }
  return { command: { seriesId, revision: series.revision, fromIndex, targets }, skipped }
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
    // Lock waits on later visits can carry the batch past its first start.
    const now = ctx.clock()
    requireThat(Number.isSafeInteger(now), 'invalid_clock')
    requireThat(earliest > now, 'stale_revision', 409)
    return { occurrences }
  })
}

async function runMoves(ctx, client, store, moves, preview) {
  const { bookings } = ctx.api(moveStorage(client, ctx.scope, store, moves, preview))
  const occurrences = []
  for (const { id, revision, startTime, index } of moves) {
    try {
      const receipt = await bookings.reschedule({ id, revision, startTime, key: randomUUID() })
      occurrences.push(preview ? { index, startTime, available: true } : { index, startTime, receipt })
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
  return withPostgresTransaction(ctx.pool, async ({ client, storage }) => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY')
    const store = storage(ctx.scope)
    const series = await loadSeries(client, ctx, seriesId, false)
    const view = await seriesView(series, ctx.api(store).bookings)
    const now = ctx.clock()
    const selection = selectRange(view, fromIndex, now)
    const moves = moveSchedule(view, selection, shift, now)
    const occurrences = await runMoves(ctx, client, store, moves, true)
    const available = occurrences.length > 0 && occurrences.every(row => row.available)
    return { ...selection, available, occurrences }
  })
}

export async function rescheduleSeries(options, input) {
  const { seriesId, key, revision, fromIndex, targets } = batchCommand(input, true)
  const shift = normalizeShift(input.shift)
  const ctx = seriesContext(options)
  const intent = { action: 'rescheduleSeries', revision, fromIndex, shift, targets,
    timezone: ctx.timezone, offering: ctx.offering }
  return editSeries(ctx, seriesId, key, intent, async (series, bookings, client, store) => {
    const view = await seriesView(series, bookings)
    const now = ctx.clock()
    const selection = selectRange(view, fromIndex, now)
    const moves = moveSchedule(view, selection, shift, now)
    requireThat(JSON.stringify(selection.command.targets) === JSON.stringify(targets), 'stale_revision', 409)
    requireThat(moves.length, 'no_eligible_occurrences', 409)
    const occurrences = await runMoves(ctx, client, store, moves, false)
    const end = ctx.clock()
    requireThat(Number.isSafeInteger(end), 'invalid_clock')
    requireThat(moves.every(move => move.start > end && Date.parse(move.startTime) > end), 'stale_revision', 409)
    return { occurrences }
  })
}
