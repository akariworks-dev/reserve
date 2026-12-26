import type { Pool, PoolClient } from 'pg'

// A new bound needs a new function and index together. Existing readers may
// still use the previous pair during a rolling upgrade.
const ownerActivityVersion = 'v1'
export const ownerBound = `reserve_core.owner_activity_upper_bound_${ownerActivityVersion}`
const ownerIndex = `claims_owner_activity_${ownerActivityVersion}`
const boundBody = `
  SELECT LEAST(
    (body->>'expiresAt')::bigint,
    MAX((line->>'blockedEnd')::bigint)
  )
  FROM jsonb_array_elements(body->'lines') AS line
`

// PostgreSQL does not refresh expression indexes after CREATE OR REPLACE.
// Refuse to overwrite a previously installed version, even on a partial upgrade.
const ownerActivitySchema = `
    DO $migration$
    BEGIN
      IF to_regprocedure('${ownerBound}(jsonb)') IS NULL THEN
        CREATE FUNCTION ${ownerBound}(body jsonb)
          RETURNS bigint LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
          SET search_path = pg_catalog
          AS $bound$${boundBody}$bound$;
      ELSIF EXISTS (
        SELECT 1 FROM pg_catalog.pg_proc
        WHERE oid = '${ownerBound}(jsonb)'::regprocedure
          AND prosrc IS DISTINCT FROM $bound$${boundBody}$bound$
      ) THEN
        RAISE EXCEPTION 'Conflicting definition of ${ownerBound}. Use a new owner activity version.';
      END IF;

      IF to_regclass('reserve_core.${ownerIndex}') IS NULL THEN
        CREATE INDEX ${ownerIndex} ON reserve_core.claims
          (scope, (body->>'actor'), ${ownerBound}(body))
          WHERE body->>'status' NOT IN ('cancelled', 'released');
      ELSIF NOT EXISTS (
        SELECT 1
        FROM pg_catalog.pg_index i
        JOIN pg_catalog.pg_depend d ON d.objid = i.indexrelid
        WHERE i.indexrelid = 'reserve_core.${ownerIndex}'::regclass
          AND i.indrelid = 'reserve_core.claims'::regclass
          AND i.indisvalid
          AND d.classid = 'pg_class'::regclass
          AND d.refclassid = 'pg_proc'::regclass
          AND d.refobjid = '${ownerBound}(jsonb)'::regprocedure
      ) THEN
        RAISE EXCEPTION 'Invalid or incompatible index reserve_core.${ownerIndex}';
      END IF;
    END
    $migration$;
`

// Run explicitly during provisioning. These tables are independent of Payload.
export async function installPostgres(pool: Pool | PoolClient): Promise<void> {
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
    ${ownerActivitySchema}
    CREATE TABLE IF NOT EXISTS reserve_core.deliveries (
      scope text NOT NULL, key text NOT NULL, body jsonb NOT NULL,
      PRIMARY KEY (scope, key)
    );
    CREATE INDEX IF NOT EXISTS deliveries_head ON reserve_core.deliveries (
      scope, (body->'job'->>'consumer'), (body->'job'->>'claimId'), ((body->'job'->>'revision')::bigint)
    ) WHERE body ? 'job';
    -- Blocked and dead jobs stay in deliveries_head until promoted or resumed.
    CREATE INDEX IF NOT EXISTS deliveries_due ON reserve_core.deliveries (
      scope, ((body->'job'->>'dueAt')::bigint), key
    ) WHERE body ? 'job' AND (body->'job'->>'dueAt')::bigint IS NOT NULL;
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
