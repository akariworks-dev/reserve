import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { Pool } from 'pg'
import { createReserve, type Host, type ReserveOptions } from '@akariworks/reserve'
import type { createPostgresStorage } from '@akariworks/reserve-postgres'
import { catalog, clock, stage, visits } from './fixtures.js'

type Release = {
  createReserve: (config: ReserveOptions) => Pick<Host, 'forAdmin' | 'forRequest'>
  createPostgresStorage: typeof createPostgresStorage
}

// Seed with one release, then check persisted state using the other release
// without configuring pendingMs on the reader. Each case owns a fresh scope.
export async function seedDeadline(pool: Pool, writer: Release, convert: boolean) {
  const scope = randomUUID()
  const request = { scope, principal: 'customer' }
  let now = clock()
  const settings = { pendingMs: 1000, holdMs: 5000 }
  const reserve = writer.createReserve({
    clock: () => now,
    ...(writer.createReserve === createReserve ? { settings } : { rules: settings }),
    storage: scope => writer.createPostgresStorage(pool, { scope }),
  })
  await reserve.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog())
  const api = reserve.forRequest(request)
  const plan = visits([stage])
  const input = { plan, key: 'timed' }
  const hold = convert ? await api.holds.create(input) : undefined
  if (hold) {
    assert.equal(hold.expiresAt, now + 5000)
    now += 4999
  }
  function issue(client: typeof api) {
    return hold
      ? client.holds.convert({ id: hold.id, revision: hold.revision, key: 'convert' })
      : client.bookings.create(input)
  }
  const pending = await issue(api)
  assert.equal(pending.status, 'pending')
  assert.equal(pending.expiresAt, now + 1000)
  return async (reader: Release) => {
    const client = reader.createReserve({
      clock: () => now,
      storage: scope => reader.createPostgresStorage(pool, { scope }),
    }).forRequest(request)
    now += 999
    assert.equal((await client.availability.evaluate({ plan })).available, false)
    assert.equal((await client.bookings.get({ id: pending.id })).status, 'pending')
    now++
    assert.deepEqual(await issue(client), pending)
    assert.equal((await client.bookings.get({ id: pending.id })).status, 'expired')
    await assert.rejects(client.bookings.confirm({
      id: pending.id, revision: pending.revision, key: 'late',
    }), { code: 'pending_expired' })
    assert.equal((await client.availability.evaluate({ plan })).available, true)
  }
}
