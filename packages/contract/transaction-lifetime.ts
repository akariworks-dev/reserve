import { verifyStorage } from '@akariworks/reserve-testing'
import { createBookingFactory } from '@akariworks/reserve/adapter'
import { createAdmin } from '@akariworks/reserve/admin'
import { catalog, clock, historical, stage, visits } from './fixtures.ts'
import type { BookingStorage, BookingWriter, Reader, CommandRecord, Storage, Transaction } from '@akariworks/reserve/storage'
import assert from 'node:assert/strict'

// Use a fresh independent scope. A retained method must never run on a
// pooled connection or mutate a draft that has already become live state.
async function verifyTransactionLifetime(storage: Storage) {
  for (const outcome of ['commit', 'rollback']) {
    const key: [string, string] = ['owner', outcome]
    const row: CommandRecord = { intent: 'create', receipt: { id: 'late', revision: 1, status: 'pending', expiresAt: null } }
    let record!: Transaction['record']
    let command!: Transaction['command']
    let lock!: Transaction['lock']
    const work = storage.transaction(async tx => {
      record = tx.record
      command = tx.command
      lock = tx.lock
      await lock([], [])
      await tx.record(...key, row)
      assert.deepEqual(await tx.command(...key), row)
      if (outcome === 'rollback') throw Error('abort')
    })
    if (outcome === 'commit') await work
    else await assert.rejects(work, /abort/)
    const late: [string, string] = ['owner', 'late-' + outcome]
    const lost = { code: 'transaction_lost', status: 503 }
    await assert.rejects(record(...late, row), lost)
    await assert.rejects(command(...key), lost)
    await assert.rejects(lock([], []), lost)
    await storage.transaction(async next => {
      // A new transaction on the same store must never revive the old handle.
      await assert.rejects(record(...late, row), lost)
      await assert.rejects(command(...key), lost)
      assert.equal(await next.command(...late), undefined)
      assert.deepEqual(await next.command(...key), outcome === 'commit' ? row : undefined)
    })
  }
}

// Both journals are append-only. A rejected insert must also roll back
// earlier writes in the same transaction, leaving the original replay intact.
async function verifyJournalConflicts(storage: Storage) {
  const row: CommandRecord = {
    intent: 'create', receipt: { id: 'first', revision: 1, status: 'pending', expiresAt: null },
  }
  const event = { ...row.receipt, principal: 'owner', eventId: 'original', action: 'create', occurredAt: 1 }
  await storage.transaction(async tx => {
    await tx.record('owner', 'original', row)
    await tx.enqueue(event)
  })
  for (const journal of ['command', 'event']) {
    await assert.rejects(storage.transaction(async tx => {
      await tx.record('owner', journal, row)
      if (journal === 'command') await tx.record('owner', 'original', { ...row, intent: 'cancel' })
      else await tx.enqueue({ ...event, id: 'second' })
    }), journal)
    await storage.transaction(async tx => {
      assert.equal(await tx.command('owner', journal), undefined)
      assert.deepEqual(await tx.command('owner', 'original'), row)
      assert.deepEqual(await tx.event('original'), event)
    })
  }
}

// A successful SQL statement can still signal a failed write through its row count.
async function verifyCaughtWrite(store: Storage) {
  const change = catalog().services[0]
  const marker = { status: 'delivered', deliveredAt: clock() } as const
  let failure: unknown
  await assert.rejects(store.transaction(async tx => {
    await tx.setDelivery('early', marker)
    const { updateCatalog } = tx
    await assert.rejects(updateCatalog('services', { ...change, id: 'absent' }), error => {
      failure = error
      return error instanceof Error && 'code' in error && error.code === 'catalog_changed'
    })
  }), error => failure !== undefined && error === failure)
  assert.equal(await store.transaction(tx => tx.delivery('early')), undefined)
}

async function verifyCatalogConflicts(store: Storage) {
  const seed = catalog()
  for (const kind of ['services', 'resources'] as const) {
    const row = seed[kind][0]
    await store.transaction(tx => tx.insertCatalog(kind, row))
    const before = await store[kind]([row.id])
    assert.equal(before.size, 1)
    for (const operation of ['insert', 'update']) {
      const id = 'rollback-' + operation
      await assert.rejects(store.transaction(async tx => {
        await tx.insertCatalog(kind, { ...row, id })
        if (operation === 'insert') await tx.insertCatalog(kind, row)
        else await tx.updateCatalog(kind, { ...row, id: 'absent' })
      }), { code: 'catalog_changed', status: 409 })
      assert.deepEqual(await store[kind]([row.id, id, 'absent']), before)
    }
  }
}

async function verifyClaimState(store: Storage) {
  const base = { ...historical(), revision: 1 }
  const busy = (now: number) => store.busy(['staff0'], 0, 9_000_000_000_000, now)
  await store.transaction(tx => tx.save({ ...base, status: 'held', expiresAt: 50 }))
  assert.equal((await busy(49)).length, 1)
  assert.deepEqual(await busy(50), [])
  const last = await store.claim(base.id)
  for (const invalid of [
    { status: 'held', expiresAt: null },
    { status: 'confirmed', expiresAt: 50 },
    { status: 'cancelled', expiresAt: 50 },
    { status: 'pending', expiresAt: 1.5 },
    { status: 'expired', expiresAt: null },
  ]) {
    await assert.rejects(store.transaction(tx => {
      // @ts-expect-error Simulate a malformed state from an untyped writer.
      return tx.save({ ...base, revision: 2, ...invalid })
    }), { code: 'invalid_claim_state', status: 503 })
    assert.deepEqual(await store.claim(base.id), last)
    assert.equal((await busy(49)).length, 1)
  }
  await store.transaction(tx => tx.save({ ...base, revision: 2, status: 'released', expiresAt: null }))
  assert.deepEqual(await busy(49), [])
  assert.equal((await store.claim(base.id))?.lines.length, 2)
}

// Deliberately omit worker, catalog mutation and raw session methods.
function bookingReader(source: Reader): Reader {
  return {
    resources: ids => source.resources(ids),
    services: ids => source.services(ids),
    claim: id => source.claim(id),
    ownerClaims: (actor, now) => source.ownerClaims(actor, now),
    busy: (...args) => source.busy(...args),
  }
}

async function verifyBookingAtomicity(store: Storage) {
  await createAdmin(store).catalog.apply(catalog())
  const scope = 'checkout'
  const principal = 'customer'
  const input = { key: 'create', plan: visits([stage]) }
  const targets = ['audit', 'mail']
  const fault = Error('write interrupted')
  const bulk = await store.transaction(async tx => !!tx.appendDeliveries)
  const cuts = ['claim', 'receipt', 'event', 'first job', 'last job']
  if (bulk) cuts.push('batch')
  for (const cut of [...cuts, 'success']) {
    const stop = (step: string) => { if (step === cut) throw fault }
    const storage: BookingStorage = {
      ...bookingReader(store),
      transaction: work => store.transaction(tx => {
        let jobs = 0
        const writer: BookingWriter = {
          ...bookingReader(tx),
          lock: (...args) => tx.lock(...args),
          lockKey: (...args) => tx.lockKey(...args),
          lockCommand: (...args) => tx.lockCommand(...args),
          command: (...args) => tx.command(...args),
          queueHead: (...args) => tx.queueHead(...args),
          async save(claim) { await tx.save(claim); stop('claim') },
          async record(...args) { await tx.record(...args); stop('receipt') },
          async enqueue(event) { await tx.enqueue(event); stop('event') },
          async setDelivery(...args) {
            await tx.setDelivery(...args)
            stop(++jobs === 1 ? 'first job' : 'last job')
          },
        }
        if (cut === 'batch') writer.appendDeliveries = async (...args) => {
          assert.ok(tx.appendDeliveries)
          await tx.appendDeliveries(...args)
          stop('batch')
        }
        return work(writer)
      }),
    }
    const ids = ['booking', 'event']
    const bind = createBookingFactory({
      clock, outbox: targets, constraints: { maxActivePerOwner: 1 },
      newId() { const id = ids.shift(); assert.ok(id); return id },
    })
    const api = bind(selected => { assert.equal(selected, scope); return storage }, { scope, principal })
    const success = cut === 'success'
    if (success) {
      const receipt = await api.bookings.create(input)
      assert.equal(receipt.id, 'booking')
      assert.deepEqual(await api.bookings.create(input), receipt)
    } else {
      await assert.rejects(api.bookings.create(input), error => error === fault, cut)
    }
    // Read through a fresh transaction. A partial write must not survive a cut.
    await store.transaction(async tx => {
      const at = Date.parse(stage.startTime)
      assert.equal(!!await tx.claim('booking'), success, cut)
      assert.equal((await tx.busy(['staff0', 'pool'], at, at + 1, clock())).length, success ? 2 : 0, cut)
      assert.equal(!!await tx.command(principal, input.key), success, cut)
      assert.equal(!!await tx.event('event'), success, cut)
      for (const target of targets) {
        const key = JSON.stringify([scope, 'event', target])
        assert.equal((await tx.delivery(key))?.status, success ? 'queued' : undefined, cut)
        assert.equal((await tx.outboxStats(target, clock())).pending, success ? 1 : 0, cut)
      }
    })
  }
}

// Each case gets a fresh scope. Keep driver faults and host ownership local.
export const storageChecks = [
  ['atomic booking with a minimal writer', verifyBookingAtomicity],
  ['claim state and occupancy', verifyClaimState],
  ['transaction lifetime', verifyTransactionLifetime],
  ['journal conflicts', verifyJournalConflicts],
  ['catalog conflicts', verifyCatalogConflicts],
  ['caught writer conflict rolls back prior writes', verifyCaughtWrite],
  ['storage contract', verifyStorage],
] as const
