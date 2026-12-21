import { requireThat } from '@akariworks/reserve-contracts'

export function valid(value: unknown): asserts value {
  requireThat(!!value, 'calendar_unavailable', 503)
}

export function retry(response: Response) {
  const header = response.headers.get('retry-after')
  const delay = header === null ? 1000 : /^\d+$/.test(header)
    ? Number(header) * 1000 : Math.max(0, Date.parse(header) - Date.now())
  return { retryAfterMs: Number.isFinite(delay) ? delay : 1000 }
}

// The host owns credential retrieval. Stop waiting at the request deadline
// and never forward host exceptions (which may contain secrets) to the outbox.
export async function bearer(load: () => Promise<string>, signal: AbortSignal) {
  signal.throwIfAborted()
  let stop!: () => void
  const aborted = new Promise<never>((_, reject) => {
    stop = () => reject(signal.reason)
  })
  signal.addEventListener('abort', stop, { once: true })
  try {
    const token = await Promise.race([Promise.resolve().then(load), aborted])
    signal.throwIfAborted()
    valid(typeof token === 'string' && /^[!-~]+$/.test(token))
    return token
  } catch {
    signal.throwIfAborted()
    valid(false)
  } finally {
    signal.removeEventListener('abort', stop)
  }
}

export async function readJSON(response: Response) {
  try {
    return await response.json()
  } catch {
    valid(false)
  }
}

// Cleanup cannot override a final status, including a revoked binding.
export async function discard(response: Response) {
  try {
    await response.body?.cancel()
  } catch {
    // The provider already answered. No response data is needed here.
  }
}
