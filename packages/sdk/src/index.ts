import { mapOperations, type Engine, type Search, type SearchResult } from '@akariworks/reserve-contracts'
import { transport } from './transport.js'

export { ReserveApiError } from './transport.js'
export type * from '@akariworks/reserve-contracts'

type Client = {
  [G in keyof Engine]: {
    [M in keyof Engine[G]]: M extends 'search'
      ? <T extends Search>(input: T, signal?: AbortSignal) => Promise<SearchResult<T>>
      : Engine[G][M] extends (input: infer Input) => infer Result
        ? (input: Input, signal?: AbortSignal) => Result
        : never
  }
}

export function createReserveClient(options: { baseURL?: string; fetch?: typeof fetch } = {}): Client {
  const post = transport(options)
  return mapOperations(({ path }) => post(path)) as Client
}
