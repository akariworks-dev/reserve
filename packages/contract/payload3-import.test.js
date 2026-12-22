import test from 'node:test'
import assert from 'node:assert/strict'
import { createReserve } from '@akariworks/reserve'
import { importClaims } from '@akariworks/reserve/admin'
import { memoryStorage } from '@akariworks/reserve-testing'
import { importPayload3Export, payload3Claims } from '../examples/payload3-import.js'
import { historical, catalog, clock } from './fixtures.js'

test('Payload 3 migration reconciles occupied resources, strips PII and permits replay', async () => {
  const record = historical('42')
  const rows = [{ id: 42, guest: { email: 'private' }, status: 'confirmed',
    items: record.lines.map(({resource,service,startTime,endTime,guestCount}) =>
      ({resource,service,startTime,endTime,guestCount})) }]
  const snapshots = new Map([['42',record]])
  const claims = payload3Claims(rows,snapshots)
  assert.deepEqual(claims,[record])
  const store = memoryStorage(catalog())
  const batch = { claims, clock, pendingUntil:'start' }
  assert.equal((await importClaims(store,batch)).planned,1)
  assert.equal(await store.claim('42'),undefined)
  assert.equal((await importClaims(store,{...batch,dryRun:false})).inserted,1)
  assert.equal((await importClaims(store,{...batch,dryRun:false})).unchanged,1)
  assert.throws(() => payload3Claims(rows,new Map()))
  assert.throws(() => payload3Claims([...rows,...rows],snapshots))
  rows[0].items.reverse()
  assert.throws(() => payload3Claims(rows,snapshots))
})

test('Payload 3 conversion requires explicit offsets and rejects malformed item lists', () => {
  const record = historical('42')
  const line = record.lines[0]
  const row = { id: 42, status: 'pending', ...line }
  const snapshots = new Map([['42', { actor: record.actor, lines: [{ ...line }] }]])
  for (const items of [{}, false, '']) {
    assert.throws(() => payload3Claims([{ ...row, items }], snapshots), /Reconcile reservation/)
  }
  for (const items of [undefined, null, []]) {
    const [claim] = payload3Claims([{ ...row, items }], snapshots)
    assert.deepEqual(claim.lines, [line])
  }
  snapshots.get('42').lines[0].startTime = '2032-01-05T10:00:00+01:00'
  assert.equal(payload3Claims([row], snapshots).length, 1)
  snapshots.get('42').lines[0].startTime = '2032-01-05T09:00:00'
  assert.throws(() => payload3Claims([row], snapshots), { code: 'invalid_time' })
})

test('tenant exports can reuse an ID with separate owners and the host pending cutoff', async () => {
  const stores = new Map(['alpha', 'beta'].map(scope => [scope, memoryStorage(catalog())]))
  const reserve = createReserve({
    storage: scope => stores.get(scope), clock, settings: { pendingUntil: 'start', pendingMs: 1 },
  })
  const record = historical('42')
  const rows = [{ id: 42, status: 'pending', items: record.lines }]
  const migrate = (scope, grants, dryRun = true) => {
    const snapshots = new Map([['42', { actor: scope + '-owner', lines: record.lines }]])
    return reserve.importClaims({ scope, grants, claims: payload3Claims(rows, snapshots), dryRun })
  }
  for (const [scope, store] of stores) {
    await assert.rejects(migrate(scope, { manageCatalog: true }, false), { code: 'forbidden' })
    const grants = { importClaims: true }
    assert.deepEqual(await migrate(scope, grants), { dryRun: true, planned: 1, inserted: 0, unchanged: 0 })
    assert.equal(await store.claim('42'), undefined)
    assert.equal((await migrate(scope, grants, false)).inserted, 1)
    assert.deepEqual(await migrate(scope, grants, false), { dryRun: false, planned: 0, inserted: 0, unchanged: 1 })
  }
  for (const [scope, store] of stores) {
    const claim = await store.claim('42')
    assert.equal(claim.actor, scope + '-owner')
    assert.equal(claim.expiresAt, Date.parse(record.lines[0].startTime))
  }
})

function tenantExport(count) {
  const snapshots = new Map()
  const rows = Array.from({ length: count }, (_, index) => {
    const id = String(index + 1)
    const claim = historical(id)
    snapshots.set(id, claim)
    return { id, status: 'cancelled', items: claim.lines }
  })
  return { scope: 'alpha', grants: { importClaims: true }, rows, snapshots }
}

test('conversion catches duplicate normalized IDs across batches before any storage access', async () => {
  const reserve = createReserve({ storage: () => assert.fail('unexpected storage access') })
  const input = tenantExport(501)
  input.rows[500].id = 1
  await assert.rejects(importPayload3Export(reserve, { ...input, dryRun: false }), /Duplicate reservation 1$/)
  await assert.rejects(importPayload3Export(reserve, { ...input, rows: [], grants: {} }), { code: 'forbidden' })
  await assert.rejects(importPayload3Export(reserve, { ...input, dryrun: false }), { code: 'unknown_field' })
})

for (const code of ['import_conflict', 'owner_limit']) {
  test('independent previews miss cross-batch ' + code + ' and apply rolls back the second batch', async () => {
    const store = memoryStorage(catalog())
    const reserve = createReserve({
      storage: () => store, clock, constraints: { maxActivePerOwner: 1 },
    })
    const input = tenantExport(502)
    input.rows[0].status = input.rows[501].status = 'confirmed'
    if (code === 'import_conflict') input.snapshots.get('502').actor = 'other-owner'
    else input.rows[501].items = input.snapshots.get('502').lines = [
      { ...input.rows[501].items[0], resource: 'staff1', service: 'other' },
    ]
    assert.deepEqual(await importPayload3Export(reserve, input),
      { dryRun: true, batches: 2, planned: 502, inserted: 0, unchanged: 0 })
    assert.equal(store.inspect().claims.size, 0)
    const apply = { ...input, dryRun: false }
    await assert.rejects(importPayload3Export(reserve, apply), { code })
    assert.equal(store.inspect().claims.size, 500)
    assert.equal(await store.claim('501'), undefined)
    assert.equal(await store.claim('502'), undefined)
    await assert.rejects(importPayload3Export(reserve, apply), { code })
    input.snapshots.get('1').actor = 'changed'
    await assert.rejects(importPayload3Export(reserve, apply), { code: 'import_mismatch' })
    assert.equal(store.inspect().claims.size, 500)
  })
}
