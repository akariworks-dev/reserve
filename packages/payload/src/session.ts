import type { SQLiteAdapter } from '@payloadcms/db-sqlite'
import type { Payload, PayloadRequest } from 'payload'
import { ReservationError } from '@akariworks/reserve'

type SqlSession = SQLiteAdapter['sessions'][string]['db']
type TransactionID = PayloadRequest['transactionID']

// An ID can be reused. Pin both the registry entry and the Drizzle connection
// before request parsing, authorization or a Local API hook can replace either.
function pinSession(payload: Payload, id: Awaited<TransactionID>) {
  if (id == null) return
  const entry = payload?.db?.sessions?.[id]
  if (!entry || typeof entry !== 'object' || !('db' in entry) || !entry.db || typeof entry.db !== 'object') return
  // Payload 3 types the registry entry as unknown. Both SQL adapters expose
  // the same Drizzle transaction union on the session.
  const db = entry.db as SqlSession
  return { id, db, active: () => payload.db.sessions?.[id] === entry && entry.db === db }
}

export function captureSession(payload: Payload, req?: PayloadRequest, expected = req?.transactionID) {
  // Payload may replace its pending promise with the resolved transaction ID.
  // An early validation failure can also leave the promise unused.
  const original = expected != null && typeof expected === 'object'
    ? Promise.resolve(expected).then(id => pinSession(payload, id))
    : pinSession(payload, expected)
  if (original instanceof Promise) void original.catch(() => {})

  async function use<R>(work: (db: SqlSession) => R | Promise<R>): Promise<R> {
    const session = await original
    if (!session || req?.payload !== payload) throw new ReservationError('transaction_lost', 503)
    const observed = req.transactionID
    if (await observed !== session.id || req.payload !== payload ||
        (req.transactionID !== observed && req.transactionID !== session.id) || !session.active())
      throw new ReservationError('transaction_lost', 503)
    return work(session.db)
  }
  // Reserve owns cleanup only after initTransaction returned a concrete ID.
  const active = () => !(original instanceof Promise) && original?.active() === true
  return { use, db: () => use(db => db), active }
}

export type Session = ReturnType<typeof captureSession>
