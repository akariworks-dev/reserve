import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { withPostgresTransaction } from '@akariworks/reserve-postgres'

function fixture(run) {
  const commands = []
  const releases = []
  const client = Object.assign(new EventEmitter(), {
    async query(sql) {
      commands.push(sql)
      await run?.(sql)
      return { command: sql.split(' ')[0], rows: [] }
    },
    release(discard) {
      releases.push(Boolean(discard))
    },
  })
  return { pool: { connect: async () => client }, client, commands, releases }
}

test('failed rollback preserves the primary error and evicts the unusable connection', async () => {
  const cause = Error('write failed')
  const { pool, client, commands, releases } = fixture((sql) => {
    if (sql === 'ROLLBACK') throw Error('connection lost')
  })
  await assert.rejects(
    withPostgresTransaction(pool, async () => {
      throw cause
    }),
    (e) => e === cause,
  )
  assert.equal(commands.at(-1), 'ROLLBACK')
  assert.deepEqual(releases, [true])
  assert.equal(client.listenerCount('error'), 0)
})

test('a disconnect between statements invalidates joined storage and the outer checkout', async () => {
  const { pool, client, commands, releases } = fixture()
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

test('even a caught falsy rejection poisons the transaction without poisoning the pool', async () => {
  const { pool, client, commands, releases } = fixture()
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

test('a lost commit response never causes an implicit retry or client reuse', async () => {
  const cause = Error('commit response lost')
  const { pool, client, commands, releases } = fixture((sql) => {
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

test('a disconnect during BEGIN prevents the host callback from starting', async () => {
  const cause = Error('connection lost')
  const { pool, client, releases } = fixture((sql) => {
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

test('finishing a second scope cannot hide an unfinished joined callback', async () => {
  const { pool, commands, releases } = fixture()
  const resume = Promise.withResolvers()
  let unfinished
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
  test(`an abandoned joined ${kind} drains SQL before rollback and release`, async () => {
    const started = Promise.withResolvers()
    const resume = Promise.withResolvers()
    const { pool, commands, releases } = fixture(async sql => {
      if (sql.startsWith('SELECT')) {
        started.resolve()
        await resume.promise
      }
    })
    let operation
    const host = withPostgresTransaction(pool, async ({ storage }) => {
      const store = storage('pending')
      operation = kind === 'read'
        ? store.claim('one')
        : store.transaction(tx => tx.lockCommand('owner', 'checkout'))
      await started.promise
    })
    host.catch(() => {})
    try {
      await started.promise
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
