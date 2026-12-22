import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createAdmin } from '@akariworks/reserve/admin'
import { createPostgresStorage } from '@akariworks/reserve-postgres'
import { createWaitlist, installWaitlist } from '@akariworks/reserve-waitlist'
import { catalog, clock, stage, visits } from './fixtures.ts'

export async function prepareWaitlist(source) {
  await installWaitlist(source)
  const scope = randomUUID()
  await createAdmin(createPostgresStorage(source, { scope })).catalog.apply(catalog())
  let now = clock()
  const attempts = []
  const worker = pool => createWaitlist({
    scope, pool, reserve: { clock: () => now },
    webhook: { endpoint: 'https://test.invalid/events', secret: 'example-signing-key',
      fetch: async (_, { body }) => {
        attempts.push(JSON.parse(body))
        return new Response(null, { status: attempts.length === 2 ? 503 : 204 })
      } },
  })
  const before = worker(source)
  const input = { plan: visits([stage]), key: 'join' }
  const first = await before.forOwner('first').join(input)
  const offer = await before.match({ ...input, key: 'open' })
  assert.equal(offer.entryId, first.entryId)
  assert.equal((await before.drain()).retry, 1)
  const second = await before.forOwner('second').join(input)
  return async destination => {
    const restored = worker(destination)
    assert.deepEqual(await restored.forOwner('first').join(input), first)
    assert.deepEqual(await restored.forOwner('first').get(first.entryId), offer)
    assert.deepEqual(await restored.match({ ...input, key: 'open' }), offer)
    assert.equal(await restored.match({ ...input, key: 'busy' }), null)
    assert.equal((await restored.drain()).delivered, 1)
    assert.equal(attempts.at(-1).event.entryId, second.entryId)
    now += 1000
    assert.equal((await restored.drain()).delivered, 1)
    assert.deepEqual(attempts.at(-1), attempts[1])
    now = offer.expiresAt
    const page = await restored.poll()
    assert.equal(page.expired[0].entryId, first.entryId)
    assert.equal(page.offers[0].entryId, second.entryId)
    const accept = { entryId: second.entryId, revision: page.offers[0].revision, key: 'accept' }
    const customer = restored.forOwner('second')
    const result = await customer.accept(accept)
    assert.equal(result.booking.status, 'pending')
    assert.deepEqual(await customer.accept(accept), result)
  }
}
