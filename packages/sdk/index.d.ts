import type { Engine, Search, SearchResult, Check, CheckResult } from '@reserve/engine'
export type { BookingStep, BookingIntent, Convert, MoveInput, MovePreview, PlanInput, Change, Check, CheckResult, Create, DaySummary, Offer, Receipt, Search, SearchResult, Stage } from '@reserve/engine'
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
    search<T extends Search>(input: T, signal?: AbortSignal): Promise<SearchResult<T>>
    check(input: Check, signal?: AbortSignal): Promise<CheckResult>
  }
  bookings: Commands<Engine['bookings']>
  holds: Commands<Engine['holds']>
}
