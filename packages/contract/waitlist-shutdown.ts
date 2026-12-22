/// <reference lib="es2024.promise" />
import type { Waitlist, WaitlistOptions } from '@akariworks/reserve-waitlist/adapter'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setImmediate } from 'node:timers/promises'
import { clock, stage, visits } from './fixtures.ts'

export async function verifyWaitlistShutdown(open: (options: WaitlistOptions) => Waitlist) {
  for (const accepted of [true, false]) {
    const started = Promise.withResolvers<AbortSignal>()
    const release = Promise.withResolvers<void>()
    const keys: string[] = []
    let now = clock()
    let enabled = false
    const worker = open({
      scope: randomUUID(),
      reserve: { clock: () => now },
      webhook: {
        endpoint: 'https://receiver.test/events', secret: 'example-signing-key',
        async fetch(_, init) {
          const { headers, signal } = init ?? {}
          assert(signal)
          if (!enabled) throw Error('pre-aborted drain attempted delivery')
          const key = new Headers(headers).get('idempotency-key')
          assert(key)
          keys.push(key)
          if (keys.length === 1) {
            started.resolve(signal)
            await release.promise
            if (!accepted) signal.throwIfAborted()
          } else if (!accepted && keys.length === 2) {
            return new Response(null, { status: 503 })
          }
          return new Response(null, { status: 204 })
        },
      },
    })
    const owner = worker.forOwner('customer')
    const { entryId, revision } = await owner.join({ key: 'join', plan: visits([stage]) })
    await owner.leave({ entryId, revision, key: 'leave' })
    const reason = Error('host shutdown')
    await assert.rejects(worker.drain({ signal: AbortSignal.abort(reason) }), e => e === reason)
    assert.equal(keys.length, 0)
    enabled = true
    const controller = new AbortController()
    let settled = false
    const running = worker.drain({ signal: controller.signal }).finally(() => { settled = true })
    try {
      const signal = await Promise.race([started.promise, running.then(() => assert.fail('no webhook'))])
      controller.abort(reason)
      await setImmediate()
      assert.equal(signal.aborted, true)
      assert.equal(settled, false)
    } finally {
      release.resolve()
      await assert.rejects(running, e => e === reason)
    }
    assert.ok(keys[0])
    assert.equal(keys.length, 1)
    if (!accepted) {
      // Shutdown must not spend an attempt. The first real failure costs one second.
      assert.equal((await worker.drain()).retry, 1)
      now += 1000
      assert.equal((await worker.drain({ limit: 1 })).delivered, 1)
      assert.deepEqual(keys, [keys[0], keys[0], keys[0]])
    }
    // Only the successor remains, even if shutdown raced with a successful response.
    assert.equal((await worker.drain()).delivered, 1)
    assert.notEqual(keys.at(-1), keys[0])
  }
}
