import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createReserve } from '@akariworks/reserve'
import { createPostgresStorage, installPostgres, withPostgresTransaction } from '@akariworks/reserve-postgres'
import { reader } from '../postgres/reader.js'
import { catalog, clock, historical, stage, visits } from './fixtures.ts'
import { waitForLock } from './postgres-lock.ts'

export async function verifyOwnerQuotas(t, pool) {
  const storage = scope => createPostgresStorage(pool, { scope })
  const reserve = createReserve({ storage, clock })
  await t.test('owner activity index upgrades existing history and supports both reads', () => verifyUpgrade(pool))

  await t.test('owner activity reads stay scoped and honor overridden claim reads', async () => {
    const scope = randomUUID()
    const store = storage(scope)
    await reserve.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog())
    const api = reserve.forRequest({ scope, principal: 'owner' })
    const { id } = await api.bookings.create({ key: 'quota', plan: visits([stage]) })
    const claim = await store.claim(id)
    const projected = [{
      id, status: claim.status, expiresAt: claim.expiresAt,
      lines: claim.lines.map(({ endTime }) => ({ endTime })),
    }]
    assert.deepEqual(await store.ownerActivity('other', clock()), [])
    assert.deepEqual(await storage(randomUUID()).ownerActivity('owner', clock()), [])
    const check = async reader => {
      assert.deepEqual(await reader.ownerActivity('owner', clock()), projected)
      const decorated = { ...reader, ownerClaims: async () => [] }
      assert.deepEqual(await decorated.ownerActivity('owner', clock()), [])
    }
    await check(store)
    await store.transaction(check)
  })
  await t.test('owner history uses the latest allocation and the exclusive expiry boundary', async () => {
    const store = storage(randomUUID())
    const claim = historical('multi')
    const [line] = claim.lines
    const { blockedEnd } = line
    const latestAllocation = { ...line, resource: 'late', blockedEnd: blockedEnd + 1000 }
    const trailingAllocation = { ...line, resource: 'last' }
    const visit = {
      ...claim, revision: 1, expiresAt: null,
      lines: [line, latestAllocation, trailingAllocation],
    }
    await store.transaction(async tx => {
      await tx.save(visit)
      await tx.save({ ...visit, id: 'hold', status: 'held', expiresAt: blockedEnd + 1 })
      await tx.save({ ...visit, id: 'cancelled', status: 'cancelled' })
      await tx.save({ ...visit, id: 'single', lines: [line] })
    })
    async function check(now, expectedIds) {
      for (const read of ['ownerClaims', 'ownerActivity']) {
        const rows = await store[read]('owner', now)
        assert.deepEqual(rows.map(row => row.id).sort(), expectedIds)
      }
    }
    await check(blockedEnd - 1, ['hold', 'multi', 'single'])
    await check(blockedEnd, ['hold', 'multi'])
    await check(blockedEnd + 1, ['multi'])
    await check(blockedEnd + 1000, [])
    await store.transaction(tx => tx.save({ ...visit, revision: 2, lines: [line] }))
    await check(blockedEnd + 1, [])
  })
  await t.test('historical imports recheck the owner quota after a concurrent booking commits', async () => {
    const scope = randomUUID()
    await reserve.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog())
    const limited = storage => createReserve({
      storage, clock, constraints: { maxActivePerOwner: 3 }, plugins: [{ name: 'clinic-limit', constraints: { maxActivePerOwner: 1 } }],
    })
    const batch = { scope, grants: { importClaims: true }, claims: [historical()] }
    assert.equal((await limited(storage).importClaims(batch)).planned, 1)
    const started = Promise.withResolvers()
    let pending
    await withPostgresTransaction(pool, async first => {
      await limited(first.storage).forRequest({ scope, principal: 'owner' }).bookings.create({
        key: 'other-room', plan: visits([{ ...stage, service: 'other', resource: 'staff1' }]),
      })
      pending = withPostgresTransaction(pool, async second => {
        await second.client.query("SET LOCAL lock_timeout='5s'")
        started.resolve((await second.client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid)
        return limited(second.storage).importClaims({ ...batch, dryRun: false })
      })
      pending.catch(error => started.reject(error))
      const waiter = await started.promise
      await waitForLock(first.client, pending, { waiter, operation: 'import quota', advisory: true })
    })
    await assert.rejects(pending, { code: 'owner_limit' })
    assert.equal(await storage(scope).claim('old'), undefined)
  })
  await t.test('the third visit locks the patient across rooms and SQL sessions', async () => {
    const scope = randomUUID()
    await reserve.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog())
    const request = { scope, principal: 'patient' }
    const limited = storage => createReserve({ storage, clock, constraints: { maxActivePerOwner: 3 } })
    const book = (api, hour, resource) => api.bookings.create({
      key: hour + resource,
      plan: visits([{ service: 'other', resource, startTime: '2032-01-05T' + hour + ':00Z' }]),
    })
    for (const hour of ['09', '10']) await book(limited(storage).forRequest(request), hour, 'staff0')
    const started = Promise.withResolvers()
    let pending
    await withPostgresTransaction(pool, async first => {
      await book(limited(first.storage).forRequest(request), '11', 'staff0')
      pending = withPostgresTransaction(pool, async second => {
        await second.client.query("SET LOCAL lock_timeout='5s'")
        started.resolve((await second.client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid)
        return book(limited(second.storage).forRequest({
          scope, principal: 'reception', owner: 'patient', grants: { actForOwner: true },
        }), '11', 'staff1')
      })
      pending.catch(error => started.reject(error))
      const pid = await started.promise
      await waitForLock(first.client, pending, { waiter: pid, operation: 'owner quota', advisory: true })
    })
    await assert.rejects(pending, { code: 'owner_limit' })
    for (const table of ['claims', 'commands', 'events']) {
      const result = await pool.query(`SELECT * FROM reserve_core.${table} WHERE scope=$1`, [scope])
      assert.equal(result.rowCount, 3)
    }
  })
}

// Exercise the real installer and reader in a private schema. Roll back all DDL
// so concurrent contract suites can continue using reserve_core.
async function verifyUpgrade(pool) {
  const client = await pool.connect()
  const schema = 'quota_' + randomUUID().replaceAll('-', '')
  const query = (sql, args) => client.query(sql.replaceAll('reserve_core', schema), args)
  try {
    await client.query('BEGIN')
    await query(`
      CREATE SCHEMA reserve_core;
      CREATE TABLE reserve_core.claims (
        scope text NOT NULL, ref text NOT NULL, revision bigint NOT NULL, body jsonb NOT NULL,
        PRIMARY KEY (scope, ref)
      );
      CREATE INDEX claims_owner ON reserve_core.claims (scope, (body->>'actor'));
      INSERT INTO reserve_core.claims
        SELECT 'clinic', n::text, 1, jsonb_build_object(
          'actor', 'patient', 'id', n::text, 'status', 'confirmed', 'expiresAt', null,
          'lines', jsonb_build_array(jsonb_build_object('blockedEnd', n, 'endTime', '2032-01-05T10:00:00Z'))
        )
        FROM generate_series(1, 5000) AS n;
    `)
    await installPostgres({ query })
    await installPostgres({ query })
    await query(`
      INSERT INTO reserve_core.allocations (scope, claim, resource, low, high, units)
        SELECT scope, ref, 'room', 0, ref::bigint, 1 FROM reserve_core.claims;
      ANALYZE reserve_core.claims, reserve_core.allocations;
    `)
    const store = reader(async (sql, ...args) => {
      const values = ['clinic', ...args]
      const { rows } = await query('EXPLAIN (FORMAT JSON) ' + sql, values)
      const plan = rows[0]['QUERY PLAN'][0].Plan
      assert.ok(usesOwnerIndex(plan), JSON.stringify(plan))
      return query(sql, values)
    })
    for (const read of ['ownerClaims', 'ownerActivity']) {
      const rows = await store[read]('patient', 4999)
      assert.deepEqual(rows.map(row => row.id), ['5000'])
    }

    await query(`
      SAVEPOINT index_conflict;
      ALTER INDEX reserve_core.claims_owner_activity_v1 RENAME TO original_activity_index;
      CREATE INDEX claims_owner_activity_v1 ON reserve_core.claims (ref);
    `)
    await assert.rejects(installPostgres({ query }), /Invalid or incompatible index/)
    await query('ROLLBACK TO SAVEPOINT index_conflict')

    // A changed function body must never silently reuse the existing index.
    await query(`
      CREATE OR REPLACE FUNCTION reserve_core.owner_activity_upper_bound_v1(body jsonb)
      RETURNS bigint LANGUAGE sql IMMUTABLE AS 'SELECT 0::bigint'
    `)
    await assert.rejects(installPostgres({ query }), /Conflicting definition/)
  } finally {
    try {
      await client.query('ROLLBACK')
    } finally {
      client.release()
    }
  }
}

function usesOwnerIndex(plan) {
  return plan['Index Name'] === 'claims_owner_activity_v1' || plan.Plans?.some(usesOwnerIndex)
}
