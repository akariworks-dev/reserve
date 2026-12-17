import { randomUUID } from 'node:crypto'
import { requireThat } from '@akariworks/reserve-contracts'
import { createWebhookSender } from '@akariworks/reserve-webhooks'

// Resolve the marker across engine copies. A hostile thrown object must never
// prevent finishing the lease or turn a retryable failure into a permanent one.
/** @param {unknown} error */
function permanent(error) {
  try {
    return error instanceof Error &&
      Reflect.get(error, Symbol.for('@akariworks/reserve/PermanentDeliveryError')) === true
  } catch {
    return false
  }
}

/**
 * @param {Parameters<typeof import('./adapter.js').bindWaitlist>[1]} transaction
 * @param {string} scope
 * @param {(offset?: number) => number} clock
 * @param {import('./index.js').WaitlistOptions['webhook']} webhook
 * @returns {import('./index.js').Waitlist['drain']}
 */
export function delivery(transaction, scope, clock, webhook) {
  const send = webhook && createWebhookSender(webhook)
  return async ({ limit = 25 } = {}) => {
    requireThat(send, 'webhook_not_configured')
    requireThat(Number.isInteger(limit) && limit >= 1 && limit <= 100)
    const result = { delivered: 0, skipped: 0, retry: 0, stopped: 0, lost: 0 }
    for (let i = 0; i < limit; i++) {
      const token = randomUUID()
      const job = await transaction(tx => {
        const now = clock()
        requireThat(Number.isSafeInteger(now + 90000), 'invalid_clock')
        return tx.claim(now, now + 90000, token)
      })
      if (!job) break
      const { event, current, attempts } = job
      /** @type {'delivered' | 'skipped' | 'stopped' | 'retry'} */
      let outcome = 'delivered'
      let due = null
      const expiry = event.status === 'offered' ? event.expiresAt : null
      if (event.status === 'offered' && (current !== 'offered' || expiry === null || clock() >= expiry)) {
        outcome = 'skipped'
      } else {
        try {
          await send({ ...event, type: 'waitlist.' + event.status }, { scope, deliveryId: event.eventId })
        } catch (error) {
          if (attempts >= 8 || permanent(error)) {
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
    return result
  }
}
