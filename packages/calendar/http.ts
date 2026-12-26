import { valid } from './snapshot.js'
export { valid }

export function retry(response: Response) {
  const header = response.headers.get('retry-after')
  const delay = header === null ? 1000 : /^\d+$/.test(header)
    ? Number(header) * 1000 : Math.max(0, Date.parse(header) - Date.now())
  return { retryAfterMs: Number.isFinite(delay) ? delay : 1000 }
}

export function calendarPost({ accessToken, request = fetch, timeoutMs = 10000 }: {
  accessToken: () => Promise<string>
  request?: typeof fetch
  timeoutMs?: number
}) {
  valid(Number.isSafeInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 2147483647)
  return async (url: string, body: object, headers?: Record<string, string>) => {
    const signal = AbortSignal.timeout(timeoutMs)
    const token = await bearer(accessToken, signal)
    return request(url, {
      method: 'POST', redirect: 'error', signal,
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    })
  }
}

// Google handles quota-specific 403 responses before the common status check.
export async function failedRead(response: Response) {
  await discard(response)
  if (response.status === 429 || response.status >= 500) return retry(response)
  valid([401, 403, 404].includes(response.status))
  return { revoked: true } as const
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
