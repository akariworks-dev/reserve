import { ReservationError } from '@reserve/engine/storage'

// Run explicitly during provisioning. These tables are independent of Payload.
export async function installPostgres(pool) {
  await pool.query(`
    CREATE SCHEMA IF NOT EXISTS reserve_core;
    CREATE TABLE IF NOT EXISTS reserve_core.catalog (
      scope text NOT NULL, kind text NOT NULL, ref text NOT NULL, body jsonb NOT NULL,
      PRIMARY KEY (scope, kind, ref)
    );
    CREATE TABLE IF NOT EXISTS reserve_core.claims (
      scope text NOT NULL, ref text NOT NULL, revision bigint NOT NULL, body jsonb NOT NULL,
      PRIMARY KEY (scope, ref)
    );
    CREATE TABLE IF NOT EXISTS reserve_core.allocations (
      scope text NOT NULL, claim text NOT NULL, resource text NOT NULL, low bigint NOT NULL,
      high bigint NOT NULL, units bigint NOT NULL, expires bigint,
      CHECK (low < high AND units > 0),
      FOREIGN KEY (scope, claim) REFERENCES reserve_core.claims (scope, ref)
    );
    CREATE INDEX IF NOT EXISTS allocations_busy ON reserve_core.allocations (scope, resource, high, low);
    CREATE INDEX IF NOT EXISTS allocations_claim ON reserve_core.allocations (scope, claim);
    CREATE TABLE IF NOT EXISTS reserve_core.commands (
      scope text NOT NULL, principal text NOT NULL, key text NOT NULL, body jsonb NOT NULL,
      PRIMARY KEY (scope, principal, key)
    );
    CREATE TABLE IF NOT EXISTS reserve_core.events (
      scope text NOT NULL, event_id text NOT NULL, claim text NOT NULL, revision bigint NOT NULL,
      body jsonb NOT NULL, PRIMARY KEY (scope, event_id), UNIQUE (scope, claim, revision)
    );
  `)
}

function reader(query) {
  async function catalog(kind, ids) {
    const { rows } = await query('SELECT ref, body FROM reserve_core.catalog WHERE scope=$1 AND kind=$2 AND ref=ANY($3)',
      kind, ids)
    return new Map(rows.map(row => [row.ref, row.body]))
  }
  return {
    resources: ids => catalog('resources', ids),
    services: ids => catalog('services', ids),
    async claim(id) {
      return (await query('SELECT body FROM reserve_core.claims WHERE scope=$1 AND ref=$2', id)).rows[0]?.body
    },
    async busy(ids, from, to, now, exclude) {
      const { rows } = await query(`SELECT resource, low, high, units, expires FROM reserve_core.allocations
        WHERE scope=$1 AND resource=ANY($2) AND high>$3 AND low<$4
        AND (expires IS NULL OR expires>$5) AND claim IS DISTINCT FROM $6`, ids, from, to, now, exclude)
      return rows.map(row => ({
        resource: row.resource, blockedStart: Number(row.low), blockedEnd: Number(row.high),
        units: Number(row.units), expiresAt: row.expires === null ? null : Number(row.expires),
      }))
    },
  }
}

function writer(query) {
  return {
    ...reader(query),
    async lockCommand(principal, key) {
      await query(`SELECT pg_advisory_xact_lock(hashtextextended(
        json_build_array('reserve_core.commands', $1::text, $2::text, $3::text)::text, 0))`, principal, key)
    },
    async lock(resources, services, editing = false) {
      for (const [kind, ids] of [['resources', resources], ['services', services]]) {
        if (!ids.length) continue
        const mode = editing || kind === 'resources' ? 'UPDATE' : 'SHARE'
        const result = await query(`SELECT ref FROM reserve_core.catalog
          WHERE scope=$1 AND kind=$2 AND ref=ANY($3) ORDER BY ref FOR ${mode}`, kind, ids)
        if (result.rowCount !== ids.length) throw new ReservationError('unknown_resource_or_service', 404)
      }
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
      return (await query('SELECT body FROM reserve_core.commands WHERE scope=$1 AND principal=$2 AND key=$3',
        principal, key)).rows[0]?.body
    },
    async record(principal, key, row) {
      await query('INSERT INTO reserve_core.commands VALUES ($1,$2,$3,$4)', principal, key, row)
    },
    async save(claim) {
      const { id, revision, status, expiresAt, lines } = claim
      if (revision === 1) {
        await query('INSERT INTO reserve_core.claims VALUES ($1,$2,$3,$4)', id, revision, claim)
      } else {
        const result = await query(`UPDATE reserve_core.claims SET revision=$3, body=$4
          WHERE scope=$1 AND ref=$2 AND revision=$3::bigint - 1`, id, revision, claim)
        if (!result.rowCount) throw new ReservationError('stale_revision', 409)
        await query('DELETE FROM reserve_core.allocations WHERE scope=$1 AND claim=$2', id)
      }
      if (status !== 'cancelled' && status !== 'released') {
        await query(`INSERT INTO reserve_core.allocations
          SELECT $1,$2,resource,"blockedStart","blockedEnd",units,$3::bigint
          FROM jsonb_to_recordset($4::jsonb)
          AS line(resource text, "blockedStart" bigint, "blockedEnd" bigint, units bigint)`,
        id, expiresAt, JSON.stringify(lines))
      }
    },
    async enqueue(event) {
      await query('INSERT INTO reserve_core.events VALUES ($1,$2,$3,$4,$5)',
        event.eventId, event.id, event.revision, event)
    },
  }
}

function scoped(db, scope, active) {
  if (typeof scope !== 'string' || !scope.length || scope.length > 128) throw new TypeError('Invalid scope')
  return async (sql, ...args) => {
    if (active && !active()) throw new ReservationError('transaction_lost', 503)
    return db.query(sql, [scope, ...args])
  }
}

// A host can include its own SQL in the same checkout. Any failed engine
// command marks the transaction for rollback, even if the host caught it.
export async function withPostgresTransaction(pool, work) {
  const client = await pool.connect()
  let active = true
  let failure
  try {
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED')
    const result = await work({
      client,
      storage(scope) {
        const query = scoped(client, scope, () => active && !failure)
        return {
          ...reader(query),
          async transaction(run) {
            if (!active || failure) throw new ReservationError('transaction_lost', 503)
            try {
              return await run(writer(query))
            } catch (error) {
              failure = error
              throw error
            }
          },
        }
      },
    })
    if (failure) throw failure
    active = false
    const end = await client.query('COMMIT')
    if (end.command !== 'COMMIT') throw new ReservationError('transaction_lost', 503)
    return result
  } catch (error) {
    active = false
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

export function createPostgresStorage(pool, { scope }) {
  return {
    ...reader(scoped(pool, scope)),
    transaction: run => withPostgresTransaction(pool, ({ storage }) => storage(scope).transaction(run)),
  }
}
