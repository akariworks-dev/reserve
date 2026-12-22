/// <reference lib="es2024.promise" />
import assert from 'node:assert/strict'
import test from 'node:test'
import { waitForLock } from './postgres-lock.ts'

const target = { waiter: 42, operation: 'checkout' }

test('a waiter failure during the last observation takes precedence over a timeout', async t => {
  let now = 0
  t.mock.method(performance, 'now', () => now)
  const pending = Promise.withResolvers<void>()
  const reason = new Error('transaction cancelled')
  const observer = {
    async query() {
      now = 5001
      pending.reject(reason)
      return { rows: [], rowCount: 0 }
    },
  }
  await assert.rejects(waitForLock(observer, pending.promise, target), error => error === reason)
})

test('an operation that finished during observation cannot prove a pending lock', async () => {
  const pending = Promise.withResolvers<void>()
  const observer = {
    async query() {
      pending.resolve()
      return { rows: [{ started: 100 }], rowCount: 1 }
    },
  }
  await assert.rejects(waitForLock(observer, pending.promise, target), /checkout finished/)
})

test('a series probe can observe a late lock beyond the former 100-query limit', async () => {
  let queries = 0
  const observer = {
    async query() {
      return { rows: ++queries === 101 ? [{ started: 123.5 }] : [] }
    },
  }
  const started = await waitForLock(observer, new Promise(() => {}), { ...target, measure: true })
  assert.equal(started, 123.5)
})

test('an absent lock still times out with both backend IDs', async t => {
  let now = 0
  t.mock.method(performance, 'now', () => now)
  const observer = {
    async query() {
      now = 5001
      return { rows: [] }
    },
  }
  await assert.rejects(
    waitForLock(observer, new Promise(() => {}), { ...target, blocker: 71, measure: true }),
    /checkout on backend 42 did not wait for 71 within 5 seconds/,
  )
})
