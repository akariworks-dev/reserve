import { mapOperations, type Engine, type Search, type SearchResult } from '@akariworks/reserve-contracts'
import { transport, type ClientMethod, type ClientOptions } from './transport.js'

export { ReserveApiError } from './transport.js'
export type * from '@akariworks/reserve-contracts'

type Client = {
  [G in keyof Engine]: {
    [M in keyof Engine[G]]: M extends 'search'
      ? <T extends Search>(input: T, signal?: AbortSignal) => Promise<SearchResult<T>>
      : ClientMethod<Engine[G][M]>
  }
}

export function createReserveClient(options: ClientOptions = {}): Client {
  const post = transport(options)
  return mapOperations(({ path }) => post(path)) as Client
}
