import { randomUUID } from 'node:crypto'
import { requireThat } from '@akariworks/reserve'
import { createWebhookSender } from '@akariworks/reserve-webhooks'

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
        return tx.claim(now, now + 90000, token)
      })
      if (!job) break
      const { event, current, attempts } = job
      let outcome = 'delivered'
      let due = null
      if (event.status === 'offered' && (current !== 'offered' || clock() >= event.expiresAt)) {
        outcome = 'skipped'
      } else {
        try {
          await send({ ...event, type: 'waitlist.' + event.status }, { scope, deliveryId: event.eventId })
        } catch (error) {
          if (attempts >= 8 || error?.[Symbol.for('@akariworks/reserve/PermanentDeliveryError')]) {
            outcome = 'stopped'
          } else {
            outcome = 'retry'
            due = clock() + 1000 * 2 ** (attempts - 1)
            // Wake up to skip the stale offer before it delays the next revision.
            if (event.status === 'offered') due = Math.min(due, event.expiresAt)
          }
        }
      }
      const saved = await transaction(tx => tx.finish(event.eventId, token, outcome, due))
      result[saved ? outcome : 'lost']++
    }
    return result
  }
}
