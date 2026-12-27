import type { QueryResultRow } from 'pg'
import type { PostgresScope } from './index.js'
import { ReservationError } from '@akariworks/reserve/storage'

export type Query = ReturnType<typeof scoped>
export type Body<T> = { body: T }
export type Pending = Set<Promise<unknown>>
export type Fail = (cause: unknown) => void

export function scoped(db: Pick<PostgresScope, 'query'>, scope: string) {
  if (typeof scope !== 'string' || !scope.length || scope.length > 128 || scope.includes('\0') || !scope.isWellFormed())
    throw new TypeError('Invalid scope')
  return async <Row extends QueryResultRow = never>(sql: string, ...args: unknown[]) => {
    return db.query<Row>(sql, [scope, ...args])
  }
}

function track<R>(operation: Promise<R>, pending: Pending, fail: Fail, host?: Pending) {
  pending.add(operation)
  host?.add(operation)
  const done = () => {
    pending.delete(operation)
    host?.delete(operation)
  }
  operation.then(done, cause => {
    fail(cause)
    done()
  })
  return operation
}

// Track the complete operation, including validation before SQL and conflicts
// detected from a successful statement with no affected rows.
export function guard(active: () => boolean, pending: Pending, fail: Fail, host?: Pending) {
  return <Args extends unknown[], R>(method: (...args: Args) => Promise<R>): (...args: Args) => Promise<R> =>
    function (this: unknown, ...args: Args): Promise<R> {
      if (!active()) return Promise.reject(new ReservationError('transaction_lost', 503))
      try {
        return track(method.apply(this, args), pending, fail, host)
      } catch (cause) {
        fail(cause)
        return Promise.reject(cause)
      }
    }
}
