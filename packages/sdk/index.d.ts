import type { Engine, Search, Offer } from '@reserve/engine'
export type { Change, Create, Offer, Receipt, Search, Stage } from '@reserve/engine'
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
    search<T extends Search>(input: T, signal?: AbortSignal): Promise<Array<T extends { projection: 'days' }
      ? { date: string } : 'days' extends T['projection'] ? Offer | { date: string } : Offer>>
  }
  bookings: Commands<Engine['bookings']>
  holds: Commands<Engine['holds']>
}
