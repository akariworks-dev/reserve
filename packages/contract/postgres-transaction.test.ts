import { dayKeys, timeKeys } from '../postgres/locking.js'
import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { Client, Pool, type PoolClient, type QueryResult } from 'pg'
import { createPostgresStorage, withPostgresScope, withPostgresTransaction } from '@akariworks/reserve-postgres'

type Response = Pick<QueryResult, 'command'> | void

function fixture(t: TestContext, run?: (sql: string) => Response | Promise<Response>) {
  const commands: string[] = []
  const releases: boolean[] = []
  const pool = new Pool()
  const client: PoolClient = Object.assign(new Client(), {
    release(discard?: Error | boolean) {
      releases.push(Boolean(discard))
    },
  })
  t.mock.method(pool, 'connect', async () => client)
  t.mock.method(client, 'query', async (sql: string) => {
    commands.push(sql)
    return await run?.(sql) ?? { command: sql.split(' ')[0], rows: [] }
  })
  return { pool, client, commands, releases }
}

for (const outcome of ['failed', 'unconfirmed']) {
  test(`${outcome} rollback preserves the primary error and evicts the client`, async t => {
    const cause = Error('write failed')
    const { pool, client, commands, releases } = fixture(t, sql => {
      if (sql !== 'ROLLBACK') return
      if (outcome === 'failed') throw Error('connection lost')
      return { command: '' }
    })
    await assert.rejects(withPostgresTransaction(pool, async () => { throw cause }), e => e === cause)
    assert.equal(commands.at(-1), 'ROLLBACK')
    assert.deepEqual(releases, [true])
    assert.equal(client.listenerCount('error'), 0)
  })
}

test('a disconnect between statements invalidates joined storage and the outer checkout', async t => {
  const { pool, client, commands, releases } = fixture(t)
  const cause = Error('connection lost')
  await assert.rejects(
    withPostgresTransaction(pool, async ({ storage }) => {
      const bound = storage('test')
      client.emit('error', cause)
      await assert.rejects(bound.claim('visit'), { code: 'transaction_lost' })
      await assert.rejects(
        bound.transaction(async () => {}),
        { code: 'transaction_lost' },
      )
    }),
    (e) => e === cause,
  )
  assert.equal(commands.includes('COMMIT'), false)
  assert.deepEqual(releases, [true])
  assert.equal(client.listenerCount('error'), 0)
})

test('even a caught falsy rejection poisons the transaction without poisoning the pool', async t => {
  const { pool, client, commands, releases } = fixture(t)
  const result = await withPostgresTransaction(pool, async ({ storage }) => {
    await storage('test')
      .transaction(async () => {
        throw null
      })
      .catch(() => {})
    return 'committed'
  }).catch((reason) => reason)
  assert.equal(result, null)
  assert.equal(commands.at(-1), 'ROLLBACK')
  assert.deepEqual(releases, [false])
  assert.equal(client.listenerCount('error'), 0)
})

test('a lost commit response never causes an implicit retry or client reuse', async t => {
  const cause = Error('commit response lost')
  const { pool, client, commands, releases } = fixture(t, sql => {
    if (sql === 'COMMIT') throw cause
  })
  let calls = 0
  await assert.rejects(
    withPostgresTransaction(pool, async () => ++calls),
    (e) => e === cause,
  )
  assert.equal(calls, 1)
  assert.equal(commands.filter((sql) => sql === 'COMMIT').length, 1)
  assert.deepEqual(releases, [true])
  assert.equal(client.listenerCount('error'), 0)
})

test('a disconnect during BEGIN prevents the host callback from starting', async t => {
  const cause = Error('connection lost')
  const { pool, client, releases } = fixture(t, sql => {
    if (sql.startsWith('BEGIN')) client.emit('error', cause)
  })
  let started = false
  await assert.rejects(
    withPostgresTransaction(pool, async () => {
      started = true
    }),
    (e) => e === cause,
  )
  assert.equal(started, false)
  assert.deepEqual(releases, [true])
  assert.equal(client.listenerCount('error'), 0)
})

test('empty locks respect both writer and host lifetime without issuing SQL', async t => {
  const { pool, commands } = fixture(t)
  const lost = { code: 'transaction_lost', status: 503 }
  await withPostgresTransaction(pool, async ({ storage }) => {
    const lock = await storage('first').transaction(async tx => {
      await tx.lock([], [])
      return tx.lock
    })
    await assert.rejects(lock([], []), lost)
  })
  assert.deepEqual(commands, ['BEGIN ISOLATION LEVEL READ COMMITTED', 'COMMIT'])
  const cause = Error('connection lost')
  const disconnected = fixture(t)
  await assert.rejects(withPostgresTransaction(disconnected.pool, ({ storage }) =>
    storage('second').transaction(async tx => {
      disconnected.client.emit('error', cause)
      await assert.rejects(tx.lock([], []), lost)
    })), error => error === cause)
  assert.deepEqual(disconnected.commands, ['BEGIN ISOLATION LEVEL READ COMMITTED'])
})

test('finishing a second scope cannot hide an unfinished joined callback', async t => {
  const { pool, commands, releases } = fixture(t)
  const resume = Promise.withResolvers<void>()
  let unfinished: Promise<void> | undefined
  try {
    await assert.rejects(withPostgresTransaction(pool, async ({ storage }) => {
      unfinished = storage('first').transaction(() => resume.promise)
      await storage('second').transaction(async () => {})
    }), { code: 'transaction_lost', status: 503 })
    assert.deepEqual(commands, ['BEGIN ISOLATION LEVEL READ COMMITTED', 'ROLLBACK'])
    assert.deepEqual(releases, [false])
  } finally {
    resume.resolve()
    await unfinished
  }
})

for (const kind of ['read', 'write']) {
  test(`an abandoned joined ${kind} drains SQL before rollback and release`, async t => {
    const started = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const { pool, commands, releases } = fixture(t, async sql => {
      if (sql.startsWith('SELECT')) {
        started.resolve()
        await resume.promise
      }
    })
    let operation: Promise<unknown> | undefined
    const host = withPostgresTransaction(pool, async ({ storage }) => {
      const store = storage('pending')
      operation = kind === 'read'
        ? store.claim('one')
        : store.transaction(tx => tx.lockCommand('owner', 'checkout'))
      await started.promise
    })
    try {
      await Promise.race([started.promise, host.then(() => assert.fail('host exited before SQL'))])
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(commands.length, 2)
      assert.deepEqual(releases, [])
    } finally {
      resume.resolve()
      await operation
      await assert.rejects(host, { code: 'transaction_lost', status: 503 })
    }
    assert.equal(commands.at(-1), 'ROLLBACK')
    assert.deepEqual(releases, [false])
  })
}

test('scoped SQL drains before rollback and closes admission immediately on host exit', async t => {
  const started = Promise.withResolvers<void>()
  const gate = Promise.withResolvers<void>()
  const { pool, commands, releases } = fixture(t, async sql => {
    if (sql === 'SELECT 1') {
      started.resolve()
      await gate.promise
    }
  })
  let late!: () => Promise<unknown>
  const outcome = withPostgresScope(pool, async scope => {
    assert.equal('client' in scope, false)
    const { query } = scope
    late = () => query('SELECT 2')
    void query('SELECT 1')
  })
  await started.promise
  await new Promise(resolve => setImmediate(resolve))
  try {
    await assert.rejects(late(), { code: 'transaction_lost' })
    assert.deepEqual(commands.slice(1), ['SELECT 1'])
    assert.deepEqual(releases, [])
  } finally {
    gate.resolve()
  }
  assert.equal((await outcome).status, 'rolled_back')
  await assert.rejects(late(), { code: 'transaction_lost' })
  assert.deepEqual(commands.slice(1), ['SELECT 1', 'ROLLBACK'])
  assert.deepEqual(releases, [false])
})

test('caught scoped SQL failure wins over subsequent errors and aborts storage access', async t => {
  const { pool, commands } = fixture(t, sql => {
    if (sql === 'SELECT bad') throw undefined
  })
  const outcome = await withPostgresScope(pool, async ({ query, storage }) => {
    await query('SELECT bad').catch(() => {})
    await assert.rejects(storage('demo').claim('one'), { code: 'transaction_lost' })
    throw Error('secondary')
  })
  assert.deepEqual(outcome, { status: 'rolled_back', cause: undefined, cleanup: [] })
  assert.deepEqual(commands.slice(1), ['SELECT bad', 'ROLLBACK'])
})

test('a caught writer conflict closes the checkout before the host can issue more SQL', async t => {
  const { pool, commands } = fixture(t)
  const outcome = await withPostgresScope(pool, async ({ storage, query }) => {
    const conflict = { code: 'stale_schedule' }
    await assert.rejects(storage('a').transaction(async tx => {
      await assert.rejects(tx.replaceSchedules('absent', [], 0), conflict)
    }), conflict)
    await assert.rejects(query('SELECT late'), { code: 'transaction_lost' })
  })
  assert.equal(outcome.status, 'rolled_back')
  assert.ok(outcome.cause instanceof Error && 'code' in outcome.cause && outcome.cause.code === 'stale_schedule')
  assert.equal(commands.includes('SELECT late'), false)
  assert.equal(commands.at(-1), 'ROLLBACK')
})

test('failed acquisition and BEGIN never enter the callback', async t => {
  const cause = Error('cannot start')
  const offline = new Pool()
  t.mock.method(offline, 'connect', async () => { throw cause })
  const { pool, releases } = fixture(t, () => { throw cause })
  for (const candidate of [offline, pool]) {
    const result = await withPostgresScope(candidate, async () => assert.fail('entered'))
    assert.deepEqual(result, { status: 'not_started', cause, cleanup: [] })
  }
  assert.deepEqual(releases, [true])
})

test('failed rollback and release preserve the original falsy cause', async t => {
  const rollback = Error('rollback')
  const release = Error('release')
  const { pool, client } = fixture(t, sql => {
    if (sql === 'ROLLBACK') throw rollback
  })
  const close = t.mock.method(client, 'release', () => { throw release })
  const result = await withPostgresScope(pool, async () => { throw null })
  assert.deepEqual(result, {
    status: 'unknown', cause: null,
    cleanup: [{ phase: 'rollback', cause: rollback }, { phase: 'release', cause: release }],
  })
  assert.equal(close.mock.callCount(), 1)
  assert.deepEqual(close.mock.calls[0].arguments, [true])
})

for (const end of ['COMMIT', 'ROLLBACK', 'lost']) {
  test('release failure cannot replace the transaction result after ' + end, async t => {
    const cause = Error('commit response lost')
    const release = Error('release')
    const { pool, client, commands } = fixture(t, sql => {
      if (sql !== 'COMMIT') return
      if (end === 'lost') throw cause
      return { command: end }
    })
    t.mock.method(client, 'release', () => { throw release })
    const result = await withPostgresScope(pool, async () => 'receipt')
    assert.deepEqual(result.cleanup, [{ phase: 'release', cause: release }])
    assert.deepEqual(commands.slice(1), ['COMMIT'])
    if (end === 'COMMIT') {
      assert.equal(result.status, 'committed')
      assert.equal(result.value, 'receipt')
    } else if (end === 'ROLLBACK') {
      assert.equal(result.status, 'rolled_back')
      assert.equal((result.cause as { code: string }).code, 'transaction_lost')
    } else {
      assert.equal(result.status, 'unknown')
      assert.equal(result.cause, cause)
    }
  })
}

test('legacy checkout reports release failure separately from success and rejection', async t => {
  const { pool, client } = fixture(t)
  const warning = t.mock.method(process, 'emitWarning', () => {})
  t.mock.method(client, 'release', () => { throw Error('private cleanup details') })
  assert.equal(await withPostgresTransaction(pool, async () => 'saved'), 'saved')
  const primary = Error('write')
  await assert.rejects(withPostgresTransaction(pool, async () => { throw primary }), e => e === primary)
  assert.equal(warning.mock.callCount(), 2)
  assert.deepEqual(warning.mock.calls[0].arguments, [
    'Reserve PostgreSQL client release failed', { code: 'RESERVE_RELEASE_FAILED' },
  ])
})

test('retained scoped query cannot reach a client reused by the next checkout', async t => {
  const { pool, commands } = fixture(t)
  const first = await withPostgresScope(pool, async ({ query }) => query)
  assert.equal(first.status, 'committed')
  const next = await withPostgresScope(pool, async ({ query }) => {
    await assert.rejects(first.value('SELECT old'), { code: 'transaction_lost' })
    await query('SELECT current')
  })
  assert.equal(next.status, 'committed')
  assert.deepEqual(commands.filter(sql => sql.startsWith('SELECT')), ['SELECT current'])
})

test('combined writes respect an in-place journal decorator', async t => {
  const { pool, commands } = fixture(t)
  const store = createPostgresStorage(pool, { scope: 'test' })
  const receipt = { id: 'claim', revision: 1, status: 'pending' as const, expiresAt: null }
  const row = { intent: 'create', receipt }
  const event = { ...receipt, principal: 'staff', eventId: 'event', action: 'create', occurredAt: 123 }
  await store.transaction(async tx => {
    const record = t.mock.method(tx, 'record')
    assert.ok(tx.recordAndEnqueue)
    await tx.recordAndEnqueue('first', row, event)
    assert.deepEqual(record.mock.calls[0].arguments, ['staff', 'first', row])
  })
  assert.equal(commands.filter(sql => sql.startsWith('INSERT INTO reserve_core.')).length, 2)
})

test('checkout timing runs after release and observer failures do not replace results', async t => {
  const { pool, releases } = fixture(t)
  const samples: { waitMs: number; acquired: boolean; heldMs: number | null; commitMs: number | null; released: number }[] = []
  const store = createPostgresStorage(pool, { scope: 'test', onCheckout(sample) {
    samples.push({ ...sample, released: releases.length })
    if (samples.length === 1) throw Error('exporter failed')
    return Promise.reject(Error('offline'))
  } })
  assert.equal(await store.transaction(async () => 'ok'), 'ok')
  const success = samples[0]!
  assert.equal(success.released, 1)
  assert(success.heldMs !== null && success.commitMs !== null && success.heldMs >= success.commitMs)
  const cause = Error('cannot connect')
  t.mock.method(pool, 'connect', async () => { throw cause })
  await assert.rejects(store.transaction(async () => {}), e => e === cause)
  assert.deepEqual(samples.map(s => s.acquired), [true, false])
  assert.equal(samples[1]?.heldMs, null)
  assert.equal(samples[1]?.commitMs, null)
  assert(samples.every(s => Number.isFinite(s.waitMs) && s.waitMs >= 0))
})

for (const stage of ['BEGIN', 'work', 'COMMIT']) {
  test('checkout reports an acquired client after failure during ' + stage, async t => {
    const cause = Error(stage)
    const { pool, releases } = fixture(t, sql => {
      if (sql.startsWith(stage)) throw cause
    })
    const samples: { acquired: boolean; heldMs: number | null; commitMs: number | null }[] = []
    const store = createPostgresStorage(pool, { scope: 'test', onCheckout: s => samples.push(s) })
    await assert.rejects(store.transaction(async () => {
      if (stage === 'work') throw cause
    }), error => error === cause)
    assert.equal(releases.length, 1)
    assert.equal(samples.length, 1)
    const { acquired, heldMs, commitMs } = samples[0]!
    assert(acquired && heldMs !== null && heldMs >= 0)
    if (stage === 'COMMIT') assert(commitMs !== null && commitMs >= 0 && commitMs <= heldMs)
    else assert.equal(commitMs, null)
  })
}

test('day locking belongs only to a dedicated native checkout', async t => {
  const { pool } = fixture(t)
  const scope = 'test'
  assert.equal(createPostgresStorage(pool, { scope, combineWrites: false }).singleCreate, undefined)
  const standard = createPostgresStorage(pool, { scope })
  assert.ok(standard.singleCreate)
  await assert.rejects(standard.singleCreate(async tx => {
    assert.equal(tx.lockCreation, undefined)
    assert.ok(tx.insertAndRecord)
    assert.equal(tx.readCreation, undefined)
    throw Error('end probe')
  }), /end probe/)
  await standard.transaction(async tx => assert.equal('insertAndRecord' in tx, false))
  const store = createPostgresStorage(pool, { scope, locking: 'resource-day' })
  assert.ok(store.singleCreate)
  assert.equal({ ...store }.singleCreate, undefined)
  await store.transaction(async tx => assert.equal('lockCreation' in tx, false))
  await withPostgresScope(pool, async host => assert.equal(host.storage(scope).singleCreate, undefined))
  const stop = Error('stop')
  let late: (() => Promise<unknown>) | undefined
  await assert.rejects(store.singleCreate(async tx => {
    const lock = tx.lockCreation
    assert.ok(lock)
    late = () => lock([])
    throw stop
  }), stop)
  assert.ok(late)
  await assert.rejects(late(), { code: 'transaction_lost' })
  const wrapped = t.mock.method(store, 'transaction')
  await assert.rejects(store.singleCreate(async tx => {
    assert.equal(tx.lockCreation, undefined)
    throw stop
  }), stop)
  assert.equal(wrapped.mock.callCount(), 1)
})

test('UTC lock keys count distinct buffered resource days and fall back above 64', () => {
  const size = 86_400_000
  const line = (resource: string, blockedStart: number, blockedEnd: number) =>
    ({ resource, service: 'visit', blockedStart, blockedEnd })
  const span = line('staff', 0, size * 64)
  assert.equal(dayKeys([span, span])?.length, 64)
  assert.equal(dayKeys([span, line('pool', 0, 1)]), undefined)
  assert.deepEqual(dayKeys([line('staff', 0, size), line('pool', -1, 1)]),
    ['["pool",-1]', '["pool",0]', '["staff",0]'])
  assert.equal(dayKeys([line('staff', 1, 1)]), undefined)
  assert.equal(dayKeys([line('staff', 0, Infinity)]), undefined)
})

test('time keys cover buffered half-open intervals in stable order within the shared day budget', () => {
  const size = 300_000
  const line = (resource: string, blockedStart: number, blockedEnd: number) =>
    ({ resource, service: 'visit', blockedStart, blockedEnd })
  const keys = (...lines: ReturnType<typeof line>[]) => timeKeys(lines, dayKeys(lines)!)
  const staff = line('staff', 0, size)
  const pool = line('pool', -1, 1)
  assert.deepEqual(keys(staff, pool, staff), ['["pool",-1]', '["pool",0]', '["staff",0]'])
  assert.deepEqual(keys(pool, staff), keys(staff, pool))
  assert.deepEqual(keys(line('staff', size, size + 1)), ['["staff",1]'])
  assert.deepEqual(keys(line('staff', size - 1, size + 1)), ['["staff",0]', '["staff",1]'])
  assert.equal(keys(line('staff', 0, 63 * size))?.length, 63)
  assert.equal(keys(line('staff', 0, 63 * size + 1)), undefined)
  assert.equal(keys(line('staff', -1, 62 * size)), undefined)
})

test('native creation options reject malformed runtime values before checkout', t => {
  const { pool, commands } = fixture(t)
  for (const invalid of [{ locking: 'time' }, { combineReads: 1 }, { combineWrites: null },
    { prepared: 'false' }, { onCheckout: true }]) {
    const options = { scope: 'test', ...invalid } as unknown as Parameters<typeof createPostgresStorage>[1]
    assert.throws(() => createPostgresStorage(pool, options), TypeError)
  }
  assert.deepEqual(commands, [])
})
