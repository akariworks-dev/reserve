// Server-only prototype for named resources. The host authenticates the
// principal, chooses a scope and supplies the same rules as single checkout.
import { randomUUID } from 'node:crypto'
import { createReserveFactory } from '@akariworks/reserve'
import { fields, id, normalizePlan, requireThat, ReservationError } from '@akariworks/reserve-contracts'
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
    )`)
}

export async function createSeries({
  pool, scope, actor, timezone = 'UTC', providers = [], offering,
  rules, plugins, policies, definitions, outbox, clock = Date.now,
}, input) {
  fields(input, ['key', 'rule', 'plan'])
  const key = id(input.key)
  fields(input.rule, ['first', 'time', 'timeZone', 'frequency', 'count', 'interval', 'fold', 'exclude'])
  const { interval = 1, fold = 'earlier', exclude = [] } = input.rule
  requireThat(Array.isArray(exclude) && exclude.length < 100 &&
    exclude.every(day => typeof day === 'string'), 'invalid_exclusions')
  const rule = { ...input.rule, interval, fold, exclude: [...exclude].sort() }
  const plan = normalizePlan(input.plan)
  const intent = { rule, plan, offering, timezone }
  const bind = createReserveFactory({ rules, plugins, policies, definitions, outbox, clock })
  const context = { scope: id(scope), principal: id(actor), timezone, providers, offering }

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
    const api = bind(() => store).forRequest(context)
    const seriesId = randomUUID()
    const occurrences = []
    for (const slot of slots) {
      try {
        const receipt = await api.bookings.create({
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
