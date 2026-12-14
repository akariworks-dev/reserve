import test from 'node:test'
import assert from 'node:assert/strict'
import { importClaims } from '@akariworks/reserve'
import { memoryStorage } from '@akariworks/reserve-testing'
import { payload3Claims } from '../examples/payload3-import.js'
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
