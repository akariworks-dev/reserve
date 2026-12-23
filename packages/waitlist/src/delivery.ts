import type { Journal, Waitlist, WaitlistOptions } from './adapter.js'
import { randomUUID } from 'node:crypto'
import { requireThat } from '@akariworks/reserve-contracts'
import { createWebhookSender } from '@akariworks/reserve-webhooks'

// Resolve the marker across engine copies. A hostile thrown object must never
// prevent finishing the lease or turn a retryable failure into a permanent one.
const permanent = Symbol.for('@akariworks/reserve/PermanentDeliveryError')

function isPermanentDeliveryError(error: unknown): boolean {
  try {
    return error instanceof Error && permanent in error && error[permanent] === true
  } catch {
    return false
  }
}

export function delivery(
  transaction: <T>(work: (tx: Pick<Journal, 'claim' | 'finish'>) => Promise<T>) => Promise<T>,
  scope: string,
  clock: (offset?: number) => number,
  webhook: WaitlistOptions['webhook'],
): Waitlist['drain'] {
  const send = webhook && createWebhookSender(webhook)
  return async ({ limit = 25, signal } = {}) => {
    requireThat(send, 'webhook_not_configured')
    requireThat(Number.isInteger(limit) && limit >= 1 && limit <= 100)
    const result = { delivered: 0, skipped: 0, retry: 0, stopped: 0, lost: 0 }
    for (let i = 0; i < limit; i++) {
      signal?.throwIfAborted()
      const token = randomUUID()
      const job = await transaction(tx => {
        const now = clock()
        requireThat(Number.isSafeInteger(now + 90000), 'invalid_clock')
        return tx.claim(now, now + 90000, token)
      })
      if (!job) break
      const { event, current, attempts } = job
      let outcome: 'delivered' | 'skipped' | 'stopped' | 'retry' = 'delivered'
      let due = null
      const expiry = event.status === 'offered' ? event.expiresAt : null
      if (event.status === 'offered' && (current !== 'offered' || expiry === null || clock() >= expiry)) {
        outcome = 'skipped'
      } else {
        try {
          // A shutdown may have arrived while the claim was committing.
          signal?.throwIfAborted()
          await send({ ...event, type: 'waitlist.' + event.status }, { scope, deliveryId: event.eventId, signal })
        } catch (error) {
          if (signal?.aborted) {
            // Complete the token-checked release before returning control to the pool owner.
            const due = clock()
            await transaction(tx => tx.finish(event.eventId, token, 'interrupted', due))
            throw signal.reason
          }
          if (attempts >= 8 || isPermanentDeliveryError(error)) {
            outcome = 'stopped'
          } else {
            outcome = 'retry'
            due = clock(1000 * 2 ** (attempts - 1))
            // Wake up to skip the stale offer before it delays the next revision.
            if (expiry !== null) due = Math.min(due, expiry)
          }
        }
      }
      const saved = await transaction(tx => tx.finish(event.eventId, token, outcome, due))
      result[saved ? outcome : 'lost']++
    }
    // A successful response still needs its acknowledgment, including on the last job.
    signal?.throwIfAborted()
    return result
  }
}
