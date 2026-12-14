// Server-only prototype for named resources. The host authenticates the
// principal, chooses a scope and supplies the same rules as single checkout.
import { randomUUID } from 'node:crypto'
import { createReserveFactory } from '@akariworks/reserve'
import { fields, id, instant, normalizePlan, requireThat, ReservationError } from '@akariworks/reserve-contracts'
import { withPostgresTransaction } from '@akariworks/reserve-postgres'
import { shiftPlan } from '../engine/dist/plan.js'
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
  rules, plugins, policies, definitions, outbox, clock = Date.now,
}) {
  const bind = createReserveFactory({ rules, plugins, policies, definitions, outbox, clock })
  const context = { scope: id(scope), principal: id(actor), timezone, providers, offering }
  return { pool, scope, actor, timezone, offering, api: store => bind(() => store).forRequest(context) }
}

export async function createSeries(options, input) {
  const { pool, scope, actor, timezone, offering, api } = seriesContext(options)
  fields(input, ['key', 'rule', 'plan'])
  const key = id(input.key)
  fields(input.rule, ['first', 'time', 'timeZone', 'frequency', 'count', 'interval', 'fold', 'exclude'])
  const { interval = 1, fold = 'earlier', exclude = [] } = input.rule
  requireThat(Array.isArray(exclude) && exclude.length < 100 &&
    exclude.every(day => typeof day === 'string'), 'invalid_exclusions')
  const rule = { ...input.rule, interval, fold, exclude: [...exclude].sort() }
  const plan = normalizePlan(input.plan)
  const intent = { rule, plan, offering, timezone }

  return withPostgresTransaction(pool, async ({ client, storage }) => {
    const store = storage(scope)
    // Serialize only retries of this scoped command. Each occurrence uses
    // the same resources and services, so the first checkout locks the set.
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
    const { bookings } = api(store)
    const seriesId = randomUUID()
    const occurrences = []
    for (const slot of slots) {
      try {
        const receipt = await bookings.create({
          key: 'series-' + seriesId + '-' + slot.index,
          plan: shiftPlan(plan, slot.startTime),
        })
        occurrences.push({ ...slot, receipt })
      } catch (error) {
        if (error instanceof ReservationError) error.occurrence = slot.index
        throw error
      }
    }
    const result = { seriesId, revision: 1, occurrences }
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
  return { ...rows[0], revision: current.rows[0].revision }
}

export async function getSeries(options, { seriesId }) {
  const ctx = seriesContext(options)
  return withPostgresTransaction(ctx.pool, async ({ client, storage }) => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY')
    const { intent, receipt, revision } = await loadSeries(client, ctx, seriesId, false)
    const { bookings } = ctx.api(storage(ctx.scope))
    const occurrences = []
    for (const { index, day, startTime, receipt: original } of receipt.occurrences) {
      const booking = await bookings.get({ id: original.id })
      occurrences.push({ index, day, originalStartTime: startTime, booking })
    }
    return { seriesId, revision, rule: intent.rule, occurrences }
  })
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
    requireThat(series.revision === revision, 'stale_revision', 409)
    const slot = series.receipt.occurrences.find(row => row.index === index)
    requireThat(slot, 'not_found', 404)
    const { bookings } = ctx.api(storage(ctx.scope))
    const command = { id: slot.receipt.id, revision: bookingRevision, key: randomUUID() }
    const receipt = action === 'cancel'
      ? await bookings.cancel(command)
      : await bookings.reschedule({ ...command, startTime })
    const result = { seriesId, index, revision: revision + 1, receipt }
    await client.query(`
      INSERT INTO reserve_series.changes (scope, series_id, command_key, intent, revision, receipt)
      VALUES ($1,$2,$3,$4,$5,$6)`, [...params, result.revision, result])
    return result
  })
}
