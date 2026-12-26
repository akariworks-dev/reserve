import { owned, report, type Observer } from './owned.js'
import type { SQLiteAdapter } from '@payloadcms/db-sqlite'
import * as cms from 'payload'
import type { Payload, PayloadRequest } from 'payload'
import { ReservationError } from '@akariworks/reserve'
import { type Storage, type Transaction } from '@akariworks/reserve/storage'

type TransactionID = PayloadRequest['transactionID']
const serial = new WeakMap<Payload['db'], Promise<void>>()

// In Payload 3 createPayloadRequest expects HTTP input. Payload 4 uses it
// for local requests and no longer exports createLocalReq.
type LocalAPI =
  | { createLocalReq(options: object, payload: Payload): Promise<PayloadRequest> }
  | { createPayloadRequest(options: { payload: Payload }): Promise<PayloadRequest> }

function createLocal(api: LocalAPI, payload: Payload): Promise<PayloadRequest> {
  return 'createLocalReq' in api
    ? api.createLocalReq({}, payload)
    : api.createPayloadRequest({ payload })
}

export function localRequest(payload: Payload) {
  return createLocal(cms, payload)
}

export function respond(body: unknown, status: number) {
  return Response.json(body, { status, headers: { 'cache-control': 'no-store' } })
}

export function routeError(req: PayloadRequest, joined: boolean, operation: string, error: unknown) {
  if (joined) throw error // The outer checkout must roll back on failure.
  if (!(error instanceof ReservationError)) {
    req.payload.logger.error({ err: error, msg: 'Reserve operation failed', operation })
    return respond({ error: 'internal_error' }, 500)
  }
  const body: { error: string; occurrence?: number } = { error: error.code }
  if ('occurrence' in error && typeof error.occurrence === 'number' && Number.isInteger(error.occurrence))
    body.occurrence = error.occurrence
  return respond(body, error.status)
}

// Payload local requests may have no body reader. Normalize synchronous
// failures as well as rejected promises without losing the request receiver.
export async function readJson(req: PayloadRequest): Promise<unknown> {
  if (req.headers?.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json')
    throw new ReservationError('unsupported_media_type', 415)
  try {
    if (req.json) return await req.json()
  } catch {
    // All unreadable request bodies share the wire error below.
  }
  throw new ReservationError('invalid_json', 400)
}

type SqlSession = SQLiteAdapter['sessions'][string]['db']

async function withSession<R>(payload: Payload, req: PayloadRequest | undefined, expected: TransactionID,
  use: (db: SqlSession) => R | Promise<R>): Promise<R> {
  const id = await expected
  if (req?.payload !== payload || id == null) throw new ReservationError('transaction_lost', 503)
  const observed = req.transactionID
  // Payload may replace its own pending promise with the resolved ID.
  // Recheck the request after that wait and enter the callback in this turn.
  if (await observed !== id || req.payload !== payload ||
      (req.transactionID !== observed && req.transactionID !== id))
    throw new ReservationError('transaction_lost', 503)
  const current = payload.db.sessions?.[id]
  if (!current || typeof current !== 'object' || !('db' in current) || !current.db || typeof current.db !== 'object')
    throw new ReservationError('transaction_lost', 503)
  // Payload 3 declares the generic session as unknown. Both SQL adapters
  // expose the shared Drizzle transaction union on the adapter session.
  return use(current.db as SqlSession)
}

export function session(payload: Payload, req: PayloadRequest | undefined, expected: TransactionID) {
  return withSession(payload, req, expected, db => db)
}

// Capture the original ID, including a pending host transaction. Payload's
// local API can otherwise start a new transaction on the same request.
type Scope = {
  db: SqlSession
  closed: boolean
  pending: Set<Promise<unknown>>
  failure?: { cause: unknown }
}

type Command = { closed: boolean; pending: number }

function guard(payload: Payload, req: PayloadRequest | undefined, expected: TransactionID,
  scope?: Scope, command?: Command) {
  return <Args extends unknown[], Result>(method: (...args: Args) => Promise<Result>) =>
    (...args: Args): Promise<Result> => {
      if (scope?.closed || command?.closed) return Promise.reject(new ReservationError('transaction_lost', 503))
      const operation = withSession(payload, req, expected, db => {
        if (command?.closed || (scope && (scope.closed || scope.db !== db)))
          throw new ReservationError('transaction_lost', 503)
        return method(...args)
      })
      if (scope) {
        scope.pending.add(operation)
        if (command) command.pending++
        const done = () => {
          scope.pending.delete(operation)
          if (command) command.pending--
        }
        operation.then(done, cause => {
          scope.failure ??= { cause }
          done()
        })
      }
      return operation
    }
}

export type Guard = ReturnType<typeof guard>

type Work<T extends Transaction, R> = (tx: T, join: () => T & Storage) => Promise<R>

export function transactions<T extends Transaction>(
  payload: Payload,
  host: PayloadRequest | undefined,
  serialize: boolean,
  bind: (req: PayloadRequest | undefined, expected: TransactionID, checked: Guard) => T,
  expected = host?.transactionID,
  observe?: Observer,
) {
  const reader = bind(host, expected, guard(payload, host, expected))

  async function run<R>(req: PayloadRequest, id: TransactionID, work: Work<T, R>, db: SqlSession, snapshot: boolean) {
    // Writers need a fresh snapshot after waiting for a command or resource lock.
    // Never change isolation on a transaction owned by the host.
    if (!snapshot && payload.db.name === 'postgres') {
      const { sql } = await import('@payloadcms/db-postgres/drizzle')
      if (!('execute' in db) || typeof db.execute !== 'function')
        throw new ReservationError('transaction_lost', 503)
      const { rows } = await db.execute(sql`SHOW transaction_isolation`)
      if (rows[0]?.transaction_isolation !== 'read committed')
        throw new ReservationError('unsupported_transaction_isolation', 503)
      if (await session(payload, req, id) !== db) throw new ReservationError('transaction_lost', 503)
    }
    const scope: Scope = { db, closed: false, pending: new Set() }
    const tx = bind(req, id, guard(payload, req, id, scope))
    let joined = 0
    // A nested command may reject before its first SQL call, or be suspended
    // between calls. Track its lifetime separately from in-flight Local API I/O.
    async function transaction<U>(command: (writer: Transaction) => Promise<U>) {
      if (scope.closed) throw new ReservationError('transaction_lost', 503)
      joined++
      try {
        return await withSession(payload, req, id, async current => {
          if (current !== db || scope.closed) throw new ReservationError('transaction_lost', 503)
          const lifetime: Command = { closed: false, pending: 0 }
          try {
            const writer = bind(req, id, guard(payload, req, id, scope, lifetime))
            const value = await command(writer)
            if (scope.failure) throw scope.failure.cause
            if (scope.closed || lifetime.pending) throw new ReservationError('transaction_lost', 503)
            return value
          } finally {
            lifetime.closed = true
          }
        })
      } catch (cause) {
        scope.failure ??= { cause }
        throw cause
      } finally {
        joined--
      }
    }
    let result: R
    try {
      result = await work(tx, () => ({ ...tx, joined: true, transaction }))
      // A caught writer rejection cannot turn earlier writes into a successful commit.
      if (scope.failure) throw scope.failure.cause
      if (joined || scope.pending.size) throw new ReservationError('transaction_lost', 503)
    } finally {
      scope.closed = true
      // A Local API hook can resume inside a write. Keep its session alive
      // until that write settles, even when the callback itself failed.
      if (scope.pending.size) await Promise.allSettled(scope.pending)
    }
    if (await session(payload, req, id) !== db) throw new ReservationError('transaction_lost', 503)
    return result
  }

  async function attempt<R>(work: Work<T, R>, snapshot: boolean) {
    let req: PayloadRequest
    try {
      req = await localRequest(payload)
    } catch (error) {
      report(observe, { owner: 'reserve', status: 'not_started' })
      throw error
    }
    return owned(req, async id => {
      if (snapshot && payload.db.name === 'postgres') {
        const { sql } = await import('@payloadcms/db-postgres/drizzle')
        const tx = await session(payload, req, id)
        if (!('execute' in tx) || typeof tx.execute !== 'function')
          throw new ReservationError('transaction_lost', 503)
        await tx.execute(sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY`)
      }
      return withSession(payload, req, id, db => run(req, id, work, db, snapshot))
    }, observe)
  }

  async function transaction<R>(work: Work<T, R>, snapshot = false): Promise<R> {
    if (host !== undefined) {
      try {
        const result = await withSession(payload, host, expected, db => run(host, expected, work, db, snapshot))
        report(observe, { owner: 'host', status: 'returned' })
        return result
      } catch (error) {
        report(observe, { owner: 'host', status: 'failed' })
        throw error
      }
    }
    if (!serialize && payload.db.name !== 'sqlite') return attempt(work, snapshot)
    // All scopes sharing one SQLite database use the same writer queue.
    const job = (serial.get(payload.db) ?? Promise.resolve()).then(() => attempt(work, snapshot))
    serial.set(payload.db, job.then(() => {}, () => {}))
    return job
  }
  return { reader, transaction }
}
