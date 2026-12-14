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
