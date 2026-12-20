import { postgresBatch } from './postgres-batch.js'
import { withPostgresTransaction } from '@akariworks/reserve-postgres'
import type { Pool } from 'pg'
import type { Receipt } from '@akariworks/reserve-contracts'
import type { SeriesCreated } from '@akariworks/reserve-contracts/series'
import type { SeriesContext } from '../index.js'
import type { SeriesJournal, executeSeries } from '../adapter.js'

type ReplayRow<K extends 'creation' | 'change'> = NonNullable<Awaited<ReturnType<SeriesJournal[K]>>>
type SeriesTransaction = Parameters<typeof executeSeries>[0]['transaction']

export async function installSeries(pool: Pool): Promise<void> {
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

function postgres({ pool, scope, actor }: SeriesContext): SeriesTransaction {
  return (readOnly, work) => withPostgresTransaction(pool, async ({ client, storage }) => {
    if (readOnly) await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY')
    const batch = postgresBatch(client, scope, storage(scope))
    const { store } = batch
    return work({
      store,
      async creation(key, intent) {
        // Match the exact 1.7 key including PostgreSQL's JSON spacing. Read
        // the receipt in a new READ COMMITTED snapshot after any lock wait.
        await client.query(`SELECT pg_advisory_xact_lock(hashtextextended(
          json_build_array('reserve_core.keys', $1::text, 'series'::text, $2::text)::text, 0))`,
        [scope, JSON.stringify([actor, key])])
        const { rows } = await client.query<ReplayRow<'creation'>>(`
          SELECT intent = $4::jsonb AS matches, receipt FROM reserve_series.creations
          WHERE scope=$1 AND principal=$2 AND command_key=$3`, [scope, actor, key, intent])
        return rows[0]
      },
      async saveCreation(key, intent, result) {
        await batch.flush()
        await client.query(`
          INSERT INTO reserve_series.creations (scope, principal, command_key, series_id, intent, receipt)
          VALUES ($1,$2,$3,$4,$5,$6)`, [scope, actor, key, result.seriesId, intent, result])
      },
      async load(seriesId, lock) {
        const params = [scope, seriesId]
        const { rows } = await client.query<{ intent: object; receipt: SeriesCreated }>(`
          SELECT intent, receipt FROM reserve_series.creations
          WHERE scope=$1 AND series_id=$2 AND principal=$3` + (lock ? ' FOR UPDATE' : ''), [...params, actor])
        if (!rows.length) return
        batch.setSeries(rows[0].receipt)
        // Under READ COMMITTED this must be a new statement after acquiring the lock.
        const current = await client.query<{ revision: number }>(`
          SELECT COALESCE(max(revision), 1) AS revision FROM reserve_series.changes
          WHERE scope=$1 AND series_id=$2`, params)
        // A bulk move establishes a new baseline. Individual edits never replace it.
        const moved = await client.query<{ item: { index: number; receipt: Receipt } }>(`
          SELECT DISTINCT ON (item->>'index') item
          FROM reserve_series.changes CROSS JOIN LATERAL jsonb_array_elements(receipt->'occurrences') item
          WHERE scope=$1 AND series_id=$2 AND intent->>'action'='rescheduleSeries'
          ORDER BY item->>'index', revision DESC`, params)
        const baseline = new Map(moved.rows.map(({ item }) => [item.index, item.receipt]))
        return { ...rows[0], revision: current.rows[0].revision, baseline }
      },
      async change(seriesId, key, intent) {
        const { rows } = await client.query<ReplayRow<'change'>>(`
          SELECT intent = $4::jsonb AS matches, receipt FROM reserve_series.changes
          WHERE scope=$1 AND series_id=$2 AND command_key=$3`, [scope, seriesId, key, intent])
        return rows[0]
      },
      async saveChange(seriesId, key, intent, result) {
        await batch.flush()
        await client.query(`
          INSERT INTO reserve_series.changes (scope, series_id, command_key, intent, revision, receipt)
          VALUES ($1,$2,$3,$4,$5,$6)`, [scope, seriesId, key, intent, result.revision, result])
      },
      async resources(ids) {
        const { rows } = await client.query<{ resource: string }>(`
          SELECT DISTINCT resource FROM reserve_core.allocations
          WHERE scope=$1 AND claim=ANY($2::text[])`, [scope, ids])
        return rows.map(row => row.resource)
      },
      async busy(ids, from, to, now, pending) {
        const { rows } = await client.query<{
          resource: string; low: string; high: string; units: string; expires: string | null
        }>(`
          SELECT resource, low, high, units, expires FROM reserve_core.allocations
          WHERE scope=$1 AND resource=ANY($2) AND high>$3 AND low<$4
          AND (expires IS NULL OR expires>$5) AND claim <> ALL($6::text[])`,
        [scope, ids, from, to, now, [...pending]])
        return rows.map(row => ({
          resource: row.resource, blockedStart: Number(row.low), blockedEnd: Number(row.high),
          units: Number(row.units), expiresAt: row.expires === null ? null : Number(row.expires),
        }))
      },
    })
  })
}

export function postgresContext(options: SeriesContext) {
  return { ...options, transaction: postgres(options) }
}
