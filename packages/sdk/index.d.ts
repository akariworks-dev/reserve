import type { Engine, Search, SearchResult } from '@akariworks/reserve-contracts'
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
export declare class ReserveApiError extends Error {
  status: number
  code: string
  occurrence?: number
  constructor(status: number, code: string)
}
export declare function createReserveClient(options?: {
  baseURL?: string
  fetch?: typeof fetch
}): Client
