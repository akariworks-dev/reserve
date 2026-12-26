import type { Catalog, CommandRecord, CreationWriter, Transaction } from '@akariworks/reserve/storage'
import { bindStorageMethods, indexesCapacity, ReservationError } from '@akariworks/reserve/storage'
import { catalogLocks } from './locking.js'
import { outbox, outboxCapabilities } from './outbox.js'
import { reader } from './reader.js'
import { guard, type Fail, type Pending, type Query, type Body } from './session.js'

export type CreationOptions = { locking: 'resource' | 'resource-day' | 'resource-time'; combineWrites: boolean; combineReads: boolean }

export function openWriter(raw: Query, active: () => boolean, host: Pending, fail: Fail, creation?: CreationOptions) {
  let closed = false
  const pending: Pending = new Set()
  const usable = () => !closed && active()
  let failure: { cause: unknown } | undefined
  const checked = guard(usable, pending, cause => {
    failure ??= { cause }
    fail(cause)
  }, host)
  // A multi-statement operation can resume after the host has returned.
  const query: Query = (sql, ...args) => {
    if (!usable()) throw new ReservationError('transaction_lost', 503)
    return raw(sql, ...args)
  }
  return {
    tx: writer(query, checked, creation),
    check() {
      if (failure) throw failure.cause
      if (pending.size) throw new ReservationError('transaction_lost', 503)
    },
    close() {
      closed = true
      if (pending.size) return Promise.allSettled(pending)
    },
  }
}

function claimSql(insert: boolean) {
  // Both allocation changes depend on RETURNING. A stale revision yields
  // no saved row, so it cannot clear or replace another writer's allocation.
  // Data-modifying CTEs share a snapshot: DELETE sees only the old lines.
  const save = insert
    ? 'INSERT INTO reserve_core.claims (scope, ref, revision, body) VALUES ($1,$2,$3,$4)'
    : `UPDATE reserve_core.claims SET revision=$3, body=$4
       WHERE scope=$1 AND ref=$2 AND revision=$3::bigint - 1`
  const remove = insert ? '' : `removed AS (
    DELETE FROM reserve_core.allocations a USING saved s
    WHERE a.scope=s.scope AND a.claim=s.ref
  ),`
  return `WITH saved AS (
      ${save} RETURNING scope, ref, body
    ), ${remove} allocated AS (
      INSERT INTO reserve_core.allocations (scope, claim, resource, low, high, units, expires)
      SELECT s.scope, s.ref, line.resource, line."blockedStart", line."blockedEnd", line.units,
        (s.body->>'expiresAt')::bigint
      FROM saved s CROSS JOIN LATERAL jsonb_to_recordset(s.body->'lines')
        AS line(resource text, "blockedStart" bigint, "blockedEnd" bigint, units bigint)
      WHERE $5::boolean
    )`
}

const insertAndRecordSql = claimSql(true) + `, recorded AS (
    INSERT INTO reserve_core.commands (scope, principal, key, body)
    SELECT scope, $6, $7, $8 FROM saved RETURNING scope
  )
  INSERT INTO reserve_core.events (scope, event_id, claim, revision, body)
  SELECT scope, $9, $2, $3, $10 FROM recorded`

function writer(query: Query, checked: ReturnType<typeof guard>, creation?: CreationOptions): Transaction {
  const { lockCatalog, lockCreation } = catalogLocks(query, !!creation, creation?.locking === 'resource-time')
  const tx = bindStorageMethods<Transaction>({
    ...reader(query),
    ...outbox(query),
    lock: lockCatalog,
    async lockKey(kind, key) {
      await query(`SELECT pg_advisory_xact_lock(hashtextextended(
        json_build_array('reserve_core.keys', $1::text, $2::text, $3::text)::text, 0))`, kind, key)
    },
    async lockCommand(principal, key) {
      await query(`SELECT pg_advisory_xact_lock(hashtextextended(
        json_build_array('reserve_core.commands', $1::text, $2::text, $3::text)::text, 0))`, principal, key)
    },
    async insertCatalog(kind, row) {
      const result = await query('INSERT INTO reserve_core.catalog VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING',
        kind, row.id, row)
      if (!result.rowCount) throw new ReservationError('catalog_changed', 409)
    },
    async updateCatalog(kind, row) {
      const result = await query('UPDATE reserve_core.catalog SET body=$4 WHERE scope=$1 AND kind=$2 AND ref=$3',
        kind, row.id, row)
      if (!result.rowCount) throw new ReservationError('catalog_changed', 409)
    },
    async replaceSchedules(id, schedules, revision) {
      const result = await query(`UPDATE reserve_core.catalog
        SET body=body || jsonb_build_object('schedules', $3::jsonb, 'scheduleRevision', $4::bigint + 1)
        WHERE scope=$1 AND kind='resources' AND ref=$2 AND coalesce((body->>'scheduleRevision')::bigint,0)=$4`,
      id, JSON.stringify(schedules), revision)
      if (!result.rowCount) throw new ReservationError('stale_schedule', 409)
      return revision + 1
    },
    async command(principal, key) {
      return (await query<Body<CommandRecord>>('SELECT body FROM reserve_core.commands WHERE scope=$1 AND principal=$2 AND key=$3',
        principal, key)).rows[0]?.body
    },
    async record(principal, key, row) {
      await query('INSERT INTO reserve_core.commands VALUES ($1,$2,$3,$4)', principal, key, row)
    },
    async save(claim) {
      const result = await query(claimSql(claim.revision === 1) + ' SELECT 1 FROM saved',
        claim.id, claim.revision, claim, indexesCapacity(claim))
      if (!result.rowCount) throw new ReservationError('stale_revision', 409)
    },
    async enqueue(event) {
      await query('INSERT INTO reserve_core.events VALUES ($1,$2,$3,$4,$5)',
        event.eventId, event.id, event.revision, event)
    },
  }, checked)
  const { command, services, record, enqueue } = tx
  const readCreation: NonNullable<CreationWriter['readCreation']> = async function (
    this: Transaction | undefined, principal, key, ids,
  ) {
    const target = this ?? tx
    if (target !== tx || target.command !== command || target.services !== services)
      return { command: await target.command(principal, key) }

    // A replay must not depend on the current catalog. The two branches are
    // mutually exclusive and the command lock was taken in an earlier statement.
    type Row = { ref: null; body: CommandRecord } | { ref: string; body: Catalog['services'][number] }
    const { rows } = await query<Row>(`WITH prior_command AS (
        SELECT body FROM reserve_core.commands WHERE scope=$1 AND principal=$2 AND key=$3
      )
      SELECT NULL::text AS ref, body FROM prior_command
      UNION ALL
      SELECT ref, body FROM reserve_core.catalog
      WHERE scope=$1 AND kind='services' AND ref=ANY($4::text[])
        AND NOT EXISTS (SELECT 1 FROM prior_command)`, principal, key, ids)
    const initial = new Map<string, Catalog['services'][number]>()
    for (const row of rows) {
      if (row.ref === null) return { command: row.body }
      initial.set(row.ref, row.body)
    }
    return { services: initial }
  }

  const recordAndEnqueue: NonNullable<Transaction['recordAndEnqueue']> = async function (
    this: Transaction | undefined, key, row, event,
  ) {
    const writer = this ?? tx
    if (writer !== tx || writer.record !== record || writer.enqueue !== enqueue) {
      await writer.record(event.principal, key, row)
      return writer.enqueue(event)
    }
    await query(`WITH recorded AS (
        INSERT INTO reserve_core.commands (scope, principal, key, body)
        VALUES ($1,$2,$3,$4) RETURNING scope
      )
      INSERT INTO reserve_core.events (scope, event_id, claim, revision, body)
      SELECT scope, $5, $6, $7, $8 FROM recorded`,
    event.principal, key, row, event.eventId, event.id, event.revision, event)
  }

  const combinedJournal = checked(recordAndEnqueue)
  const { save } = tx
  const insertAndRecord: NonNullable<CreationWriter['insertAndRecord']> = async function (
    this: Transaction | undefined, claim, key, row, event,
  ) {
    const target = this ?? tx
    if (claim.revision !== 1 || event.id !== claim.id || event.revision !== claim.revision)
      throw new ReservationError('invalid_input', 400)
    if (target !== tx || target.save !== save || target.record !== record ||
        target.enqueue !== enqueue || target.recordAndEnqueue !== combinedJournal) {
      await target.save(claim)
      if (target.recordAndEnqueue) return target.recordAndEnqueue(key, row, event)
      await target.record(event.principal, key, row)
      return target.enqueue(event)
    }
    const result = await query(insertAndRecordSql, claim.id, claim.revision, claim, indexesCapacity(claim),
      event.principal, key, row, event.eventId, event)
    if (result.rowCount !== 1) throw new ReservationError('transaction_lost', 503)
  }

  // A spread decorator must opt in explicitly to operations that bypass its methods.
  return Object.defineProperties(tx, {
    ...(creation && creation.locking !== 'resource' ? { lockCreation: { value: checked(lockCreation) } } : {}),
    ...(creation?.combineReads ? { readCreation: { value: checked(readCreation) } } : {}),
    ...(creation?.combineWrites ? { insertAndRecord: { value: checked(insertAndRecord) } } : {}),
    recordAndEnqueue: { value: combinedJournal },
    ...outboxCapabilities(tx, query, checked),
  })
}
