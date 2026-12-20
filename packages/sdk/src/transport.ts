export class ReserveApiError extends Error {
  declare occurrence?: number

  constructor(public status: number, public code: string) {
    super(code)
  }
}

type Options = { baseURL?: string; fetch?: typeof fetch }

async function responseError(response: Response, signal?: AbortSignal) {
  let body: unknown
  try {
    body = await response.json()
  } catch {
    signal?.throwIfAborted()
  }
  const data = body && typeof body === 'object' ? body : {}
  const code = 'error' in data && typeof data.error === 'string' ? data.error : 'request_failed'
  const error = new ReserveApiError(response.status, code)
  if ('occurrence' in data && typeof data.occurrence === 'number' && Number.isInteger(data.occurrence)) {
    error.occurrence = data.occurrence
  }
  return error
}

export function transport({ baseURL = '/api', fetch: send = globalThis.fetch }: Options = {}) {
  const root = baseURL.replace(/\/+$/, '')
  return (path: string) => async (input: unknown, signal?: AbortSignal): Promise<unknown> => {
    const response = await send(root + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      cache: 'no-store', signal, body: JSON.stringify(input),
    })
    if (!response.ok) throw await responseError(response, signal)
    return response.json()
  }
}

export function bindOperations<K extends string>(
  operations: readonly { name: K; path: string }[],
  options: Options,
) {
  const post = transport(options)
  return Object.fromEntries(operations.map(({ name, path }) => [name, post(path)])) as Record<K, ReturnType<typeof post>>
}
