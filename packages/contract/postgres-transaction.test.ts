import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { Client, Pool, type PoolClient, type QueryResult } from 'pg'
import { withPostgresTransaction } from '@akariworks/reserve-postgres'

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
