import type { Engine, Search, SearchResult, Check, CheckResult } from '@reserve/contracts'
export type * from '@reserve/contracts'
type Commands<T> = {
  [K in keyof T]: T[K] extends (input: infer Input) => infer Result
    ? (input: Input, signal?: AbortSignal) => Result : never
}
export declare class ReserveApiError extends Error {
  status: number
  code: string
  constructor(status: number, code: string)
}
export declare function createReserveClient(options?: { baseURL?: string; fetch?: typeof fetch }): {
  availability: {
    findPlans: Commands<Engine['availability']>['findPlans']
    search<T extends Search>(input: T, signal?: AbortSignal): Promise<SearchResult<T>>
    check(input: Check, signal?: AbortSignal): Promise<CheckResult>
    evaluate: Commands<Engine['availability']>['evaluate']
  }
  bookings: Commands<Engine['bookings']>
  holds: Commands<Engine['holds']>
}
