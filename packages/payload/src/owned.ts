import { commitTransaction, initTransaction, killTransaction, type PayloadRequest } from 'payload'
import { ReservationError } from '@akariworks/reserve'

export type PayloadTransactionEvent =
  | { owner: 'host'; status: 'returned' | 'failed' }
  | { owner: 'reserve'; status: 'not_started' | 'commit_returned' }
  | { owner: 'reserve'; status: 'unknown'; phase: 'work' | 'commit'; rollback: 'requested' | 'failed' | 'skipped' }

export type Observer = (event: PayloadTransactionEvent) => void

export function report(observe: Observer | undefined, event: PayloadTransactionEvent) {
  if (!observe) return
  try {
    const result: unknown = observe(Object.freeze(event))
    if (result !== undefined) void Promise.resolve(result).catch(() => {})
  } catch {
    // Diagnostics cannot change the checkout result.
  }
}

export async function owned<R>(
  req: PayloadRequest, work: (id: PayloadRequest['transactionID']) => Promise<R>, observe?: Observer,
) {
  const { payload } = req
  try {
    if (!await initTransaction(req)) throw new ReservationError('transaction_required', 503)
  } catch (error) {
    report(observe, { owner: 'reserve', status: 'not_started' })
    throw error
  }
  const id = req.transactionID
  const current = () => id != null && typeof id !== 'object' ? payload.db.sessions?.[id] : undefined
  const original = current()
  const owns = () => req.payload === payload && req.transactionID === id
  let phase: 'work' | 'commit' = 'work'
  try {
    if (!original) throw new ReservationError('transaction_lost', 503)
    const result = await work(id)
    // Drizzle silently returns if the session has already been removed.
    if (!owns() || original !== current()) throw new ReservationError('transaction_lost', 503)
    phase = 'commit'
    await commitTransaction(req)
    report(observe, { owner: 'reserve', status: 'commit_returned' })
    return result
  } catch (error) {
    let rollback: 'requested' | 'failed' | 'skipped' = 'skipped'
    try {
      if (original && current() === original) {
        // Payload can swallow a rollback failure. Only report the request.
        rollback = 'requested'
        await killTransaction(owns() ? req : { payload, transactionID: id })
      }
    } catch {
      rollback = 'failed'
    }
    report(observe, { owner: 'reserve', status: 'unknown', phase, rollback })
    throw error
  }
}
