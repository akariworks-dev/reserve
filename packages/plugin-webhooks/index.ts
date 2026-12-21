import { createHash, createHmac } from 'node:crypto'
import {
  definePlugin,
  PermanentDeliveryError,
  type ReservePlugin,
} from '@akariworks/reserve/extensions'

export interface WebhookOptions {
  name?: string
  endpoint: string
  secret: string
  timeoutMs?: number
  fetch?: typeof globalThis.fetch
}

// A trusted host configures the destination. Delivery runs only in the outbox worker.
export function createWebhookSender({
  endpoint,
  secret,
  timeoutMs = 5000,
  fetch: send = globalThis.fetch,
}: Omit<WebhookOptions, 'name'>) {
  const url = new URL(endpoint)
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) {
    throw new TypeError('Expected an HTTPS webhook endpoint without credentials or fragment')
  }
  if (
    typeof secret !== 'string' ||
    secret.length < 16 ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 60_000 ||
    typeof send !== 'function'
  ) {
    throw new TypeError('Invalid webhook settings')
  }
  return async (event: object, { scope, deliveryId, signal }: {
    scope: string; deliveryId: string; signal?: AbortSignal
  }) => {
    const key = createHash('sha256').update(deliveryId).digest('hex')
    const body = JSON.stringify({ scope, event, deliveryId: key })
    const signature = createHmac('sha256', secret).update(body).digest('hex')
    const timeout = AbortSignal.timeout(timeoutMs)
    const response = await send(url.href, {
      method: 'POST',
      redirect: 'error',
      body,
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': key,
        'X-Reserve-Signature': 'sha256=' + signature,
      },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
    // A stalled cancellation must not delay acknowledgment past the lease.
    void discard(response)
    if (!response.ok) {
      const status = response.status
      const message = 'Webhook delivery failed with HTTP ' + status
      if (status >= 400 && status < 500 && ![408, 425, 429].includes(status))
        throw new PermanentDeliveryError(message)
      throw new Error(message)
    }
  }
}

async function discard(response: Response) {
  try {
    await response.body?.cancel()
  } catch {
    // Cleanup cannot change the receiver's HTTP status.
  }
}

export function webhooks({ name = 'webhooks', ...options }: WebhookOptions): ReservePlugin {
  return definePlugin({ name, consumers: [{ name, deliver: createWebhookSender(options) }] })
}
