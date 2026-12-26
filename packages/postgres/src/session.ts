import type { QueryResultRow } from 'pg'
import type { PostgresScope } from './index.js'
import { ReservationError } from '@akariworks/reserve/storage'

export type Query = ReturnType<typeof scoped>
export type Body<T> = { body: T }
export type Pending = Set<Promise<unknown>>

export function scoped(db: Pick<PostgresScope, 'query'>, scope: string) {
  if (typeof scope !== 'string' || !scope.length || scope.length > 128 || scope.includes('\0'))
    throw new TypeError('Invalid scope')
  return async <Row extends QueryResultRow = never>(sql: string, ...args: unknown[]) => {
    return db.query<Row>(sql, [scope, ...args])
  }
}

export function track<R>(operation: Promise<R>, pending: Pending, host?: Pending, fail?: (cause: unknown) => void) {
  pending.add(operation)
  host?.add(operation)
  const done = () => {
    pending.delete(operation)
    host?.delete(operation)
  }
  operation.then(done, cause => {
    fail?.(cause)
    done()
  })
  return operation
}

export function guarded(query: Query, active: () => boolean, pending: Pending, host?: Pending) {
  function check() {
    if (!active()) throw new ReservationError('transaction_lost', 503)
  }
  const watch = <R>(operation: Promise<R>) => track(operation, pending, host)
  const checked: Query = <Row extends QueryResultRow = never>(sql: string, ...args: unknown[]) => {
    check()
    return watch(query<Row>(sql, ...args))
  }
  return { query: checked, check, watch }
}
