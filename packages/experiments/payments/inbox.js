// Stripe test-mode ingress. The host resolves account, scope and endpoint
// secret from trusted routing. Only verified references reach PostgreSQL.
import Stripe from 'stripe'

const supported = new Set([
  'payment_intent.amount_capturable_updated',
  'payment_intent.processing',
  'payment_intent.succeeded',
  'payment_intent.canceled',
  'payment_intent.payment_failed',
])

export async function receiveStripeEvent({ pool, scope, account, secret }, body, signature) {
  if (![scope, account, secret].every((x) => typeof x === 'string' && x.length))
    throw Error('Invalid endpoint')
  const event = Stripe.webhooks.constructEvent(body, signature, secret)
  if (event.livemode !== false || (event.account !== undefined && event.account !== account))
    throw Error('Wrong endpoint')
  if (!supported.has(event.type)) return 'ignored'
  const payment = event.data.object
  if (
    payment.object !== 'payment_intent' ||
    payment.metadata?.scope !== scope ||
    ![payment.id, event.id].every((x) => typeof x === 'string' && x.length)
  )
    throw Error('Invalid event')
  const values = [account, event.id, scope, payment.id, event.type]
  const inserted = await pool.query(
    `INSERT INTO reserve_checkout.inbox
    (account,event_id,scope,payment,kind) VALUES ($1,$2,$3,$4,$5)
    ON CONFLICT (account,event_id) DO NOTHING`,
    values,
  )
  if (inserted.rowCount) return 'stored'
  const same = await pool.query(
    `SELECT 1 FROM reserve_checkout.inbox
    WHERE account=$1 AND event_id=$2 AND scope=$3 AND payment=$4 AND kind=$5`,
    values,
  )
  if (!same.rowCount) throw Error('Event identity conflict')
  return 'duplicate'
}
