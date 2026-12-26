import type { createCalendarStore, Binding, CalendarSource, CalendarWindow } from './index.js'
import type { CalendarSnapshot } from '@akariworks/reserve'
import { checkedBinding, collect, fresh, refreshSettings, valid } from './snapshot.js'

type Database = {
  query(sql: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>
}

export async function installCalendarStore(db: Database): Promise<void> {
  await db.query('CREATE SCHEMA IF NOT EXISTS reserve_calendar')
  await db.query(`CREATE TABLE IF NOT EXISTS reserve_calendar.snapshots (
    scope text NOT NULL, code text NOT NULL, binding_id text NOT NULL,
    resource text NOT NULL, max_age_ms bigint NOT NULL CHECK (max_age_ms >= 0),
    generation bigint GENERATED ALWAYS AS IDENTITY,
    attempted bigint NOT NULL DEFAULT 0, published bigint NOT NULL DEFAULT 0,
    snapshot jsonb, PRIMARY KEY (scope, code)
  )`)
}

const table = 'reserve_calendar.snapshots'
const match = 'scope=$1 AND code=$2 AND binding_id=$3 AND resource=$4 AND max_age_ms=$5'
function values(b: Binding) {
  return [b.scope, b.code, b.bindingId, b.resource, b.maxAgeMs]
}

// Pass an autocommit pool. Attempts are ordered before calling the external
// service. No query or transaction remains open while the provider runs.
export function createPostgresCalendarStore(db: Database, options: Parameters<typeof createCalendarStore>[0] = {}) {
  const clock = options.clock ?? Date.now
  return {
    async bind(binding: Binding): Promise<void> {
      refreshSettings(options)
      const args = values(checkedBinding(binding))
      const result = await db.query(`INSERT INTO ${table} AS old
        (scope,code,binding_id,resource,max_age_ms) VALUES ($1,$2,$3,$4,$5)
        ON CONFLICT (scope,code) DO UPDATE SET
          generation=DEFAULT, binding_id=$3, resource=$4, max_age_ms=$5,
          attempted=0, published=0, snapshot=NULL
        WHERE old.binding_id <> $3 RETURNING generation`, args)
      if (!result.rows.length) {
        const same = await db.query(`SELECT 1 FROM ${table} WHERE ${match}`, args)
        valid(same.rows.length === 1)
      }
    },
    async revoke(binding: Binding): Promise<void> {
      await db.query(`DELETE FROM ${table} WHERE ${match}`, values(binding))
    },
    async read(binding: Binding): Promise<CalendarSnapshot | undefined> {
      const result = await db.query(`SELECT snapshot FROM ${table} WHERE ${match}`, values(binding))
      const snapshot = result.rows[0]?.snapshot as CalendarSnapshot | null
      if (snapshot && fresh(snapshot, clock())) return snapshot
    },
    async refresh(input: Binding, window: CalendarWindow, source: CalendarSource): Promise<boolean> {
      const settings = refreshSettings(options)
      const binding = checkedBinding(input)
      const coverage = { ...window }
      const args = values(binding)
      const start = await db.query(`UPDATE ${table} SET attempted=attempted+1
        WHERE ${match} RETURNING generation, attempted`, args)
      const attempt = start.rows[0]
      valid(attempt)
      const generation = [...args, attempt.generation]
      const snapshot = await collect({ binding }, coverage, source, settings)
      if (!snapshot) {
        await db.query(`DELETE FROM ${table} WHERE ${match} AND generation=$6 AND published < $7`,
          [...generation, attempt.attempted])
        return false
      }
      const { clock } = settings
      valid(fresh(snapshot, clock()))
      const result = await db.query(`UPDATE ${table} SET snapshot=$8::jsonb, published=$7
        WHERE ${match} AND generation=$6 AND published < $7 RETURNING published`,
        [...generation, attempt.attempted, JSON.stringify(snapshot)])
      return result.rows.length === 1
    },
  }
}
