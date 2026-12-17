import { bindQueue } from './operations.js'
export { respond } from './http.js'

export function bindWaitlist(options, transaction) {
  return bindQueue(options, transaction, async (tx, method, event, ...args) => {
    await tx[method](...args)
    await tx.enqueue(event)
  })
}
