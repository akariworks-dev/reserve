export class ReserveApiError extends Error {
  declare occurrence?: number

  constructor(public status: number, public code: string) {
    super(code)
  }
}

export type ClientOptions = { baseURL?: string; fetch?: typeof fetch }

export type ClientMethod<Method> = Method extends (input: infer Input) => infer Result
  ? (input: Input, signal?: AbortSignal) => Result
  : never

export type OperationClient<Api> = { [K in keyof Api]: ClientMethod<Api[K]> }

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

export function transport({ baseURL = '/api', fetch: send = globalThis.fetch }: ClientOptions = {}) {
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
  options: ClientOptions,
) {
  const post = transport(options)
  return Object.fromEntries(operations.map(({ name, path }) => [name, post(path)])) as Record<K, ReturnType<typeof post>>
}
