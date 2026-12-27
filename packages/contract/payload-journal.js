import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createPayloadStorage } from '@akariworks/reserve-payload'
import { createPayloadWaitlist } from '@akariworks/reserve-payload/waitlist'
import { catalog, clock, stage, visits } from './fixtures.ts'

export async function testJournalReads(t, payload, collectionPrefix) {
  await t.test('command replay reads only the body until a field hook needs the full document', async t => {
    const scope = randomUUID()
    const storage = createPayloadStorage(payload, { scope })
    const collection = 'reserve-commands'
    const field = payload.collections[collection].config.fields.find(f => f.name === 'body')
    const original = field.hooks
    t.after(() => { field.hooks = original })
    await storage.transaction(async tx => {
      const saved = { intent: 'create', receipt: { id: 'visit', revision: 1, status: 'pending', expiresAt: null } }
      await tx.record('owner', 'key', saved)
      const find = t.mock.method(payload, 'find')
      assert.deepEqual(await tx.command('owner', 'key'), saved)
      const { docs } = await find.mock.calls.at(-1).result
      assert.equal(docs[0].scope, undefined)
      field.hooks = { ...original, afterRead: [({ siblingData, value }) => {
        assert.equal(siblingData.scope, scope)
        assert.ok(siblingData.identity)
        return { ...value, intent: 'hooked' }
      }] }
      assert.deepEqual(await tx.command('owner', 'key'), { ...saved, intent: 'hooked' })
    })
  })

  await t.test('bounded queue reads keep the SQL limit and only count rows for host hooks', async t => {
    const storage = createPayloadStorage(payload, { scope: randomUUID() })
    const { hooks } = payload.collections['reserve-deliveries'].config
    const original = hooks.afterOperation
    t.after(() => { hooks.afterOperation = original })
    await storage.transaction(async tx => {
      for (const revision of [3, 1, 2]) {
        const job = { claimId: 'visit', eventId: String(revision), revision, consumer: 'calendar', dueAt: revision }
        await tx.setDelivery(job.eventId, { status: 'queued', job })
      }
      const count = t.mock.method(payload.db, 'countDistinct')
      const due = async () => (await tx.dueDeliveries(['calendar'], 3, 2)).map(job => job.revision)
      assert.deepEqual(await due(), [1, 2])
      assert.equal((await tx.queueHead('calendar', 'visit')).revision, 1)
      assert.equal(count.mock.callCount(), 0)

      let total
      hooks.afterOperation = [({ result }) => {
        total = result.totalDocs
        return result
      }]
      assert.deepEqual(await due(), [1, 2])
      assert.equal(total, 3)
      assert.equal(count.mock.callCount(), 1)
    })
  })

  await t.test('waitlist writes reuse locked identifiers within one journal and honor live hooks', async t => {
    const options = { scope: randomUUID(), collectionPrefix, layout: 'indexed' }
    const collection = collectionPrefix + '-waitlist'
    const { hooks } = payload.collections[collection].config
    const original = hooks.afterRead
    t.after(() => { hooks.afterRead = original })
    await createPayloadStorage(payload, options).seed(catalog())
    let now = clock()
    const reserve = { clock: () => now, settings: { holdMs: 300000 } }
    const queue = createPayloadWaitlist(payload, { ...options, reserve })
    const plan = visits([stage])
    const owners = new Map()
    for (const id of ['a', 'b', 'c']) {
      const owner = queue.forOwner(id)
      const { entryId } = await owner.join({ plan, key: 'join' })
      owners.set(entryId, owner)
    }
    const reads = []
    const find = payload.find.bind(payload)
    t.mock.method(payload, 'find', async args => {
      const result = await find(args)
      if (args.collection === collection && args.where?.identity && result.docs[0]?.body.state)
        reads.push(result.docs[0].body.state.entryId)
      return result
    })

    const offer = await queue.match({ plan, key: 'match' })
    assert.deepEqual(reads, [])
    await owners.get(offer.entryId).decline({ entryId: offer.entryId, revision: offer.revision, key: 'decline' })
    assert.deepEqual(reads, [offer.entryId])
    owners.delete(offer.entryId)

    // A host hook installed after head selection must still see the read before save.
    let seen = 0
    const customized = createPayloadWaitlist(payload, { ...options, reserve, readLocalOccupancy: async () => {
      hooks.afterRead = [({ doc }) => {
        if (doc.kind === 'waiting') {
          assert.equal(doc.scope, options.scope)
          assert.equal(doc.entryRef, doc.body.state.entryId)
          seen++
        }
        return doc
      }]
      return []
    } })
    const next = await customized.match({ plan, key: 'next' })
    assert.ok(seen > 0)
    assert.deepEqual(reads, [offer.entryId, next.entryId])
    hooks.afterRead = original

    now = Date.parse(stage.startTime)
    const expired = await queue.expire({ key: 'expire' })
    assert.deepEqual(new Set(expired.map(row => row.entryId)), new Set(owners.keys()))
    assert.deepEqual(reads, [offer.entryId, next.entryId])
    for (const [id, owner] of owners) assert.equal((await owner.get(id)).status, 'expired')
  })
}
