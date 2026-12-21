import { commitTransaction, initTransaction, killTransaction, type PayloadRequest } from 'payload'
import { ReservationError } from '@akariworks/reserve'

export async function owned<R>(req: PayloadRequest, work: (id: PayloadRequest['transactionID']) => Promise<R>) {
  const { payload } = req
  if (!await initTransaction(req)) throw new ReservationError('transaction_required', 503)
  const id = req.transactionID
  const ownsRequest = () => req.payload === payload && req.transactionID === id
  try {
    const result = await work(id)
    // Payload reads the mutable request again when finalizing the transaction.
    if (!ownsRequest()) throw new ReservationError('transaction_lost', 503)
    await commitTransaction(req)
    return result
  } catch (error) {
    // A hook may have cleared or replaced the ID. Only roll back our own session.
    await killTransaction(ownsRequest() ? req : { payload, transactionID: id })
    throw error
  }
}
