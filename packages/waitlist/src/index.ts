import type { Pool, QueryResultRow } from 'pg'
import type { Storage } from '@akariworks/reserve/storage'
import type { EntryEvent, NativeJournal } from './operations.js'
import type { OwnerQueue, WaitlistOptions, Waitlist } from './options.js'
export type { OwnerQueue, QueueDiagnostic, WaitlistOptions, Waitlist } from './options.js'
export type * from '@akariworks/reserve-contracts/waitlist'
import { requirePostgresCommit, withPostgresScope, type withPostgresTransaction, type PostgresScope, type PostgresObserver } from '@akariworks/reserve-postgres'
import { bindQueue as bindWaitlist } from './operations.js'
export { createWaitlistHandler } from './http.js'

export async function installWaitlist(pool: Pool): Promise<void> {
  await pool.query(`
    CREATE SCHEMA IF NOT EXISTS reserve_waitlist;
    CREATE TABLE IF NOT EXISTS reserve_waitlist.entries (
      scope text NOT NULL, entry_id text NOT NULL, owner_id text NOT NULL,
      queue text NOT NULL, priority integer NOT NULL, joined_at bigint NOT NULL,
      state jsonb NOT NULL, hold jsonb, due_at bigint,
      PRIMARY KEY (scope, entry_id)
    );
    CREATE INDEX IF NOT EXISTS waiting_order ON reserve_waitlist.entries
      (scope, queue, priority DESC, joined_at, entry_id) WHERE state->>'status'='waiting';
    CREATE INDEX IF NOT EXISTS due_entries ON reserve_waitlist.entries
      (scope, due_at, entry_id) WHERE due_at IS NOT NULL;
    CREATE TABLE IF NOT EXISTS reserve_waitlist.commands (
      scope text NOT NULL, actor text NOT NULL, command_key text NOT NULL,
      intent jsonb NOT NULL, receipt jsonb NOT NULL,
      PRIMARY KEY (scope, actor, command_key)
    );
    CREATE TABLE IF NOT EXISTS reserve_waitlist.outbox (
      event_id uuid PRIMARY KEY, scope text NOT NULL, entry_id text NOT NULL,
      revision integer NOT NULL, status text NOT NULL, expires_at bigint,
      UNIQUE (scope, entry_id, revision),
      FOREIGN KEY (scope, entry_id) REFERENCES reserve_waitlist.entries
    );
    ALTER TABLE reserve_waitlist.outbox
      ADD COLUMN IF NOT EXISTS due_at bigint DEFAULT 0,
      ADD COLUMN IF NOT EXISTS attempts integer NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS token uuid,
      ADD COLUMN IF NOT EXISTS outcome text;
    CREATE INDEX IF NOT EXISTS pending_events ON reserve_waitlist.outbox
      (scope, due_at, event_id) WHERE due_at IS NOT NULL;`)
}

export function createWaitlist(options: WaitlistOptions & { pool: Pool; onTransaction?: PostgresObserver }): Waitlist {
  const { pool, onTransaction, ...config } = options
  const { scope } = config
  return bindWaitlist(config, work =>
    withPostgresScope(pool, tx => work(journal(tx, tx.storage(scope), scope)), onTransaction).then(requirePostgresCommit))
}

// Start the joined operation before input validation. Even a rejection before
// the first journal read must roll back earlier writes if the host catches it.
export function waitlistOwnerInTransaction(
  tx: PostgresScope | Parameters<Parameters<typeof withPostgresTransaction>[1]>[0],
  options: Omit<WaitlistOptions, 'webhook'> & { owner: string },
): Pick<OwnerQueue, 'get' | 'accept'> {
  const { owner, ...config } = options
  const { scope } = config
  const store = tx.storage(scope)
  // A detached acceptance can resume after the host releases the client.
  // Recheck the joined session before every statement, including after a lock wait.
  const joined = 'query' in tx
    ? journal(tx, store, scope)
    : journal(tx.client, store, scope, query => store.transaction(query))
  const customer = bindWaitlist(config, work => work(joined)).forOwner(owner)
  return {
    get: entryId => store.transaction(() => customer.get(entryId)),
    accept: input => store.transaction(() => customer.accept(input)),
  }
}

const waitingHead = `FROM reserve_waitlist.entries
  WHERE scope=$1 AND queue=$2 AND state->>'status'='waiting' AND due_at>$3
  ORDER BY priority DESC, joined_at, entry_id LIMIT 1`

type Single<K extends 'replay' | 'read' | 'next'> = NonNullable<Awaited<ReturnType<NativeJournal[K]>>>
type Claimed = Omit<EntryEvent, 'expiresAt'> & {
  expiresAt: string | null
  attempts: number
  current: string
}

function journal(client: Pick<PostgresScope, 'query'>, store: Storage, scope: string,
  run: <T>(query: () => Promise<T>) => Promise<T> = query => query()): NativeJournal {
  const query = <Row extends QueryResultRow = never>(sql: string, params: unknown[]) =>
    run(() => client.query<Row>(sql, params))
  const rows = async <Row extends QueryResultRow = never>(sql: string, ...args: unknown[]) =>
    (await query<Row>(sql, [scope, ...args])).rows
  const one = async <Row extends QueryResultRow>(sql: string, ...args: unknown[]): Promise<Row | undefined> =>
    (await rows<Row>(sql, ...args))[0]
  async function write({ eventId, entryId, revision, status, expiresAt }: EntryEvent, sql: string, ...args: unknown[]) {
    const inserted = await rows<{ event_id: string }>(`WITH saved AS (${sql} RETURNING scope, entry_id)
      INSERT INTO reserve_waitlist.outbox (scope, entry_id, event_id, revision, status, expires_at)
      SELECT scope, entry_id, $3, $4, $5, $6 FROM saved RETURNING event_id`,
    entryId, eventId, revision, status, expiresAt, ...args)
    if (inserted.length !== 1) throw new Error('Waitlist write did not produce one event')
  }
  return {
    store,
    async replay(actor, key) {
      await query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
        [JSON.stringify(['reserve_waitlist.commands', scope, actor, key])])
      return one<Single<'replay'>>(`SELECT intent, receipt FROM reserve_waitlist.commands
        WHERE scope=$1 AND actor=$2 AND command_key=$3`, actor, key)
    },
    record(actor, key, intent, receipt) {
      return rows(`INSERT INTO reserve_waitlist.commands (scope, actor, command_key, intent, receipt)
        VALUES ($1,$2,$3,$4,$5)`, actor, key, intent, JSON.stringify(receipt))
    },
    read(owner, entryId, lock) {
      return one<Single<'read'>>(`SELECT state, hold FROM reserve_waitlist.entries
        WHERE scope=$1 AND owner_id=$2 AND entry_id=$3` + (lock ? ' FOR UPDATE' : ''), owner, entryId)
    },
    insert(event, state, owner, queue, priority, joined, due) {
      return write(event, `INSERT INTO reserve_waitlist.entries
        (scope, entry_id, owner_id, queue, priority, joined_at, state, due_at)
        VALUES ($1,$2,$7,$8,$9,$10,$11,$12)`, owner, queue, priority, joined, state, due)
    },
    save(event, state, hold) {
      return write(event, `UPDATE reserve_waitlist.entries SET state=$7, hold=$8, due_at=$9
        WHERE scope=$1 AND entry_id=$2`, state, hold, hold?.expiresAt ?? null)
    },
    next(queue, now) {
      // Direct matches wait so competing calls can fill additional places.
      return one<Single<'next'>>(`SELECT state, owner_id AS owner ${waitingHead} FOR UPDATE`, queue, now)
    },
    tryNext(queue, now) {
      // Select exactly one head before skipping locks. If it is locked or has
      // changed state, defer the whole queue instead of bypassing priority.
      return one<Single<'next'>>(`SELECT state, owner_id AS owner, joined_at::float8 AS "joinedAt" FROM reserve_waitlist.entries
        WHERE scope=$1 AND entry_id=(SELECT entry_id ${waitingHead})
          AND queue=$2 AND state->>'status'='waiting' AND due_at>$3
        FOR UPDATE SKIP LOCKED`, queue, now)
    },
    due(now, limit) {
      return rows<Awaited<ReturnType<NativeJournal['due']>>[number]>(`SELECT state FROM reserve_waitlist.entries WHERE scope=$1 AND due_at <= $2
        ORDER BY due_at, entry_id LIMIT $3 FOR UPDATE SKIP LOCKED`, now, limit)
    },
    async saveExpired(batch) {
      // due() already locked these entries. Keep the receipt in deadline order
      // in the caller, independent of the order of UPDATE ... RETURNING.
      const saved = await rows<{ event_id: string }>(`WITH saved AS (
        UPDATE reserve_waitlist.entries e SET state=b.state, hold=NULL, due_at=NULL
        FROM jsonb_to_recordset($2::jsonb) AS b("eventId" uuid, state jsonb)
        WHERE e.scope=$1 AND e.entry_id=b.state->>'entryId'
        RETURNING e.scope, e.entry_id, e.state, b."eventId" AS event_id
      )
      INSERT INTO reserve_waitlist.outbox (scope, entry_id, event_id, revision, status)
      SELECT scope, entry_id, event_id, (state->>'revision')::integer, state->>'status' FROM saved
      RETURNING event_id`, JSON.stringify(batch))
      if (saved.length !== batch.length) throw new Error('Incomplete waitlist expiry batch')
    },
    page(after, now, limit) {
      // Seek past each queue in waiting_order. Reading every member of a
      // popular queue here is unnecessary. tryNext locks its live head later.
      return rows<{ queue: string }>(`WITH RECURSIVE page(queue, n) AS (
        SELECT $2::text, 0
        UNION ALL
        SELECT head.queue, page.n+1 FROM page CROSS JOIN LATERAL (
          SELECT queue FROM reserve_waitlist.entries
          WHERE scope=$1 AND queue>page.queue AND state->>'status'='waiting' AND due_at>$3
          ORDER BY queue LIMIT 1
        ) head WHERE page.n<$4
      ) SELECT queue FROM page WHERE n>0 ORDER BY n`, after, now, limit)
    },
    async claim(now, until, token) {
      // Lock only the earliest unfinished revision per entry. Return the
      // incremented attempt count from the same statement that grants the lease.
      const row = await one<Claimed>(`WITH candidate AS (
        SELECT e.event_id, a.state->>'status' AS current
        FROM reserve_waitlist.outbox e JOIN reserve_waitlist.entries a USING (scope,entry_id)
        WHERE e.scope=$1 AND e.due_at <= $2 AND NOT EXISTS (
          SELECT 1 FROM reserve_waitlist.outbox earlier WHERE earlier.scope=e.scope
          AND earlier.entry_id=e.entry_id AND earlier.revision<e.revision AND earlier.due_at IS NOT NULL)
        ORDER BY e.due_at, e.event_id LIMIT 1 FOR UPDATE OF e SKIP LOCKED
      )
      UPDATE reserve_waitlist.outbox e SET due_at=$3, token=$4, attempts=e.attempts+1
      FROM candidate c WHERE e.scope=$1 AND e.event_id=c.event_id
      RETURNING e.event_id AS "eventId", e.entry_id AS "entryId", e.revision,
        e.status, e.expires_at AS "expiresAt", e.attempts, c.current`, now, until, token)
      if (!row) return
      const { attempts, current, expiresAt, ...event } = row
      return { event: { ...event, expiresAt: expiresAt === null ? null : Number(expiresAt) }, current, attempts }
    },
    async finish(eventId, token, outcome, due) {
      return !!await one<{ event_id: string }>(`UPDATE reserve_waitlist.outbox SET token=NULL, outcome=$4, due_at=$5,
        attempts=attempts - CASE WHEN $4='interrupted' THEN 1 ELSE 0 END
        WHERE scope=$1 AND event_id=$2 AND token=$3 RETURNING event_id`, eventId, token, outcome, due)
    },
  }
}
