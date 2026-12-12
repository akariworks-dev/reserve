import assert from 'node:assert/strict'
import { test } from 'node:test'

import { deliverWithPromise } from '../../src/integrations/delivery.js'
import { deliverWithEffect } from './runner.mjs'

for (const runner of [deliverWithEffect, deliverWithPromise]) {
  const name = runner.name
  const timeoutMs = 1000
  test(name + ' distinguishes delivery, permanent rejection and transient failure', async () => {
    assert.equal(await runner({ run: async () => {}, timeoutMs }), 'delivered')
    assert.equal(await runner({ run: async () => 'discard', timeoutMs }), 'discard')
    let calls = 0
    assert.equal(
      await runner({
        run: async () => {
          calls++
          throw Error('offline')
        },
        timeoutMs,
      }),
      'retry',
    )
    assert.equal(calls, 1)
  })
  test(name + ' signals and detaches from a stalled integration', async () => {
    let inner: AbortSignal | undefined
    const result = await runner({
      run: (signal) =>
        new Promise<never>(() => {
          inner = signal
        }),
      timeoutMs: 20,
    })
    assert.equal(result, 'timeout')
    assert.equal(inner?.aborted, true)
  })
  test(name + ' interrupts in flight and skips future sends', async () => {
    const controller = new AbortController()
    let calls = 0
    const run = (signal: AbortSignal) =>
      new Promise<never>((_, reject) => {
        calls++
        signal.addEventListener('abort', () => reject(Error('cancelled')))
        queueMicrotask(() => controller.abort())
      })
    const attempt = { run, signal: controller.signal, timeoutMs }
    assert.equal(await runner(attempt), 'interrupted')
    assert.equal(await runner(attempt), 'interrupted')
    assert.equal(calls, 1)
  })
}
