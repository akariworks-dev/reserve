import { owned } from './owned.js'
import type { SQLiteAdapter } from '@payloadcms/db-sqlite'
import * as cms from 'payload'
import type { Payload, PayloadRequest } from 'payload'
import { ReservationError, type Storage, type Transaction } from '@akariworks/reserve'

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

// Payload local requests may have no body reader. Normalize synchronous
// failures as well as rejected promises without losing the request receiver.
export async function readJson(req: PayloadRequest): Promise<unknown> {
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
type Scope = { closed: boolean; pending: Set<Promise<unknown>> }

function guard(payload: Payload, req: PayloadRequest | undefined, expected: TransactionID, scope?: Scope) {
  return <Args extends unknown[], Result>(method: (...args: Args) => Promise<Result>) =>
    (...args: Args): Promise<Result> => {
      if (scope?.closed) return Promise.reject(new ReservationError('transaction_lost', 503))
      const operation = withSession(payload, req, expected, () => method(...args))
      if (scope) {
        scope.pending.add(operation)
        const done = () => scope.pending.delete(operation)
        operation.then(done, done)
      }
      return operation
    }
}

export type Guard = ReturnType<typeof guard>

// Extension commands run against the same writer as their journal.
export function joinedStorage<T extends Transaction>(tx: T): T & Storage {
  return { ...tx, joined: true, transaction: work => work(tx) }
}

export function transactions<T extends Transaction>(
  payload: Payload,
  host: PayloadRequest | undefined,
  serialize: boolean,
  bind: (req: PayloadRequest | undefined, expected: TransactionID, checked: Guard) => T,
  expected = host?.transactionID,
) {
  const reader = bind(host, expected, guard(payload, host, expected))

  async function run<R>(req: PayloadRequest, id: TransactionID, work: (tx: T) => Promise<R>) {
    const scope: Scope = { closed: false, pending: new Set() }
    let result: R
    try {
      result = await work(bind(req, id, guard(payload, req, id, scope)))
      if (scope.pending.size) throw new ReservationError('transaction_lost', 503)
    } finally {
      scope.closed = true
      // A Local API hook can resume inside a write. Keep its session alive
      // until that write settles, even when the callback itself failed.
      if (scope.pending.size) await Promise.allSettled(scope.pending)
    }
    await session(payload, req, id)
    return result
  }

  async function attempt<R>(work: (tx: T) => Promise<R>, snapshot: boolean) {
    const req = await localRequest(payload)
    return owned(req, async id => {
      if (snapshot && payload.db.name === 'postgres') {
        const { sql } = await import('@payloadcms/db-postgres/drizzle')
        const tx = await session(payload, req, id)
        if (!('execute' in tx) || typeof tx.execute !== 'function')
          throw new ReservationError('transaction_lost', 503)
        await tx.execute(sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY`)
      }
      return run(req, id, work)
    })
  }

  async function transaction<R>(work: (tx: T) => Promise<R>, snapshot = false): Promise<R> {
    if (host !== undefined) {
      return withSession(payload, host, expected, () => run(host, expected, work))
    }
    if (!serialize && payload.db.name !== 'sqlite') return attempt(work, snapshot)
    // All scopes sharing one SQLite database use the same writer queue.
    const job = (serial.get(payload.db) ?? Promise.resolve()).then(() => attempt(work, snapshot))
    serial.set(payload.db, job.then(() => {}, () => {}))
    return job
  }
  return { reader, transaction }
}
