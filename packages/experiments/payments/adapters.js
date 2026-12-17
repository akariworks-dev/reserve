import { createRequire } from 'node:module'
import { AsyncLocalStorage } from 'node:async_hooks'
import Stripe from 'stripe'
import { StripeServerAdapter } from '@payfanout/adapter-stripe-server'

const require = createRequire(import.meta.url)
const Stripe22 = createRequire(require.resolve('@payfanout/adapter-stripe-server'))('stripe')
const { PaymentClient, EventClient, types } = require('hyperswitch-prism')
const transport = require('hyperswitch-prism/dist/src/http_client.js')
const context = new AsyncLocalStorage()
// Test-only hook in Prism 0.8.0. Keep it confined to this test process.
transport._intercept = async (req) => ({
  statusCode: 200,
  headers: {},
  body: Buffer.from(JSON.stringify(context.getStore().request(req.url, req))),
})
const id = 'pi_test'
const secretKey = 'sk_test_local'
const webhookSigningSecret = 'whsec_local'
const sdk = (Client, sim) =>
  new Client(secretKey, {
    maxNetworkRetries: 0,
    httpClient: Client.createFetchHttpClient(async (url, init) =>
      Response.json(sim.request(url, init)),
    ),
  })

function stripe(sim) {
  const client = sdk(Stripe, sim)
  const credit = (r) => ({
    id: r.id,
    amount: r.amount,
    currency: r.currency?.toUpperCase(),
    payment: r.payment_intent,
    status: r.status,
    operation: r.metadata?.reserve_credit,
  })
  return {
    start: async (key, method = 'card') =>
      (
        await client.paymentIntents.create(
          {
            amount: 5000,
            currency: 'pln',
            payment_method_types: [method],
            capture_method: method === 'card' ? 'manual' : 'automatic',
          },
          { idempotencyKey: key },
        )
      ).id,
    read: async () => {
      const p = await client.paymentIntents.retrieve(id)
      return {
        id: p.id,
        scope: p.metadata.scope,
        hold: p.metadata.hold,
        entryId: p.metadata.entryId,
        status: p.status,
        currency: p.currency.toUpperCase(),
        amount: p.amount,
        available: p.amount_capturable,
        received: p.amount_received,
      }
    },
    capture: async (key) =>
      (
        await client.paymentIntents.capture(
          id,
          { amount_to_capture: 5000 },
          { idempotencyKey: key },
        )
      ).status,
    cancel: async (key) =>
      (await client.paymentIntents.cancel(id, {}, { idempotencyKey: key })).status,
    issueCredit: async (amount, operation) =>
      credit(
        await client.refunds.create(
          { payment_intent: id, amount, metadata: { reserve_credit: operation } },
          { idempotencyKey: operation + '-refund' },
        ),
      ),
    listCredits: async () => {
      const rows = []
      const visited = new Set()
      let cursor
      for (;;) {
        const page = await client.refunds.list({
          payment_intent: id,
          limit: 100,
          ...(cursor && { starting_after: cursor }),
        })
        if (!Array.isArray(page.data)) throw Error('Invalid refund page')
        rows.push(...page.data.map(credit))
        if (page.has_more === false) return rows
        cursor = page.data.at(-1)?.id
        if (page.has_more !== true || !cursor || visited.has(cursor))
          throw Error('Incomplete refund page')
        visited.add(cursor)
      }
    },
    refund: async (amount, key) =>
      (await client.refunds.create({ payment_intent: id, amount }, { idempotencyKey: key })).status,
    verify: async (body, signature) =>
      client.webhooks.constructEvent(body, signature, webhookSigningSecret).id,
  }
}

function fanout(sim) {
  const adapter = new StripeServerAdapter({
    client: sdk(Stripe22, sim),
    environment: 'sandbox',
    secretKey,
    apiVersion: Stripe22.API_VERSION,
    webhookSigningSecret,
  })
  return {
    start: async (key, method = 'card') =>
      (
        await adapter.createPaymentSession({
          id: 'purchase',
          amount: 5000,
          currency: 'PLN',
          paymentMethodTypes: [method],
          captureMethod: method === 'card' ? 'manual' : 'automatic',
          idempotencyKey: key,
        })
      ).pspSessionId,
    read: async () => {
      const p = await adapter.retrievePayment(id)
      return {
        id: p.pspPaymentId,
        status: p.status,
        currency: p.currency,
        amount: p.amount,
        available: p.amountCapturable,
        received: p.amountCaptured,
      }
    },
    capture: async (key) => (await adapter.capturePayment(id, 5000, key)).status,
    cancel: async (key) => (await adapter.cancelPayment(id, key)).status,
    refund: async (amount, key) =>
      (await adapter.refundPayment({ pspPaymentId: id, amount, idempotencyKey: key })).status,
    verify: async (body, signature) => {
      if (!(await adapter.verifyWebhookSignature(body, { 'stripe-signature': signature })))
        throw Error('Bad signature')
      return (await adapter.parseWebhookEvent(body)).id
    },
  }
}

function prism(sim) {
  const config = { connectorConfig: { stripe: { apiKey: { value: secretKey } } } }
  const client = new PaymentClient(config)
  const amount = { minorAmount: 5000, currency: types.Currency.PLN }
  const call = (op, key, input) =>
    context.run(sim, () =>
      client[op]({
        connectorTransactionId: id,
        merchantRequestId: key,
        testMode: true,
        ...input,
      }),
    )
  const states = { AUTHORIZED: 'requires_capture', CHARGED: 'succeeded', VOIDED: 'canceled' }
  const status = (response) => states[types.PaymentStatus[response.status]] ?? 'unresolved'
  return {
    start: async (key) =>
      (
        await context.run(sim, () =>
          client.tokenAuthorize({
            merchantTransactionId: key,
            connectorToken: { value: 'pm_mock' },
            amount,
            captureMethod: types.CaptureMethod.MANUAL,
            testMode: true,
            address: { billingAddress: {} },
            returnUrl: 'https://example.invalid/return',
          }),
        )
      ).connectorTransactionId,
    verify: async (body, signature) => {
      const result = await new EventClient(config).handleEvent({
        merchantEventId: 'delivery',
        webhookSecrets: { secret: webhookSigningSecret },
        requestDetails: {
          method: types.HttpMethod.HTTP_METHOD_POST,
          uri: '/webhook',
          headers: { 'stripe-signature': signature },
          body: Buffer.from(body),
        },
      })
      if (!result.sourceVerified) throw Error('Bad signature')
      return JSON.parse(body).id
    },
    read: async () => {
      const p = await call('get', 'read', { merchantTransactionId: 'purchase', amount })
      // p.amount can echo the request. Only use money reported by the connector.
      const money = p.authorizedMoney ?? p.capturedMoney
      // Authorized total may exceed the remaining capturable amount.
      const stripeIntent = JSON.parse(p.typedConnectorResponse?.value ?? '{}')
      return {
        id: p.connectorTransactionId,
        status: status(p),
        currency: types.Currency[money?.currency],
        amount: Number(money?.minorAmount),
        available: stripeIntent.amount_capturable,
        received: p.capturedMoney ? Number(p.capturedMoney.minorAmount) : undefined,
      }
    },
    capture: async (key) =>
      status(await call('capture', key, { merchantCaptureId: key, amountToCapture: amount })),
    cancel: async (key) => status(await call('void', key, { merchantVoidId: key })),
    refund: async (minorAmount, key) => {
      const result = await call('refund', key, {
        merchantRefundId: key,
        paymentAmount: 5000,
        refundAmount: { ...amount, minorAmount },
      })
      return result.status === types.RefundStatus.REFUND_SUCCESS ? 'succeeded' : 'unresolved'
    },
  }
}

export const adapters = { stripe, fanout, prism }
