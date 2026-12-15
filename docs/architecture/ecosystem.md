# Libraries for Reserve and host applications

This survey records the initial assessment on December 15, 2026, using Reserve
1.5.0 (`383c125`) as the baseline. The [integration and failure tests](./payment-experiment.md)
followed the survey. These recommendations concern the prototype.

**Defer starting an Akari Payments project.** Multi-provider libraries already
exist. The main gap is deciding what to do with a specific booking after an
uncertain payment result. That depends on Reserve semantics and needs
[integration tests](./external-workflows.md).

## Evaluation criteria

We looked for a server-side Node.js and TypeScript library that leaves the CMS,
database and client interface to the host. Other criteria included interchangeable
adapters, explicit payment method limits, tokenized payments, status queries,
operation keys, event verification and contract tests.

Versions and dates come from npm metadata. We inspected selected files in the
PayFanout, Medusa Payment and Orvacon archives. During this static review we ran
no provider code, vendor tests or sandbox accounts. Release dates and npm maintainer
counts give limited evidence about maintenance. They cannot establish issue response
times or active contributor counts.

## Payments

| Candidate | npm release and date | Use and limitations |
| --- | --- | --- |
| [Stripe Node](https://github.com/stripe/stripe-node), MIT | [23.3.0](https://registry.npmjs.org/stripe/23.3.0), 2026-12-08 | Official single-provider SDK with npm history since 2011. Baseline for card and immediate payments. The host persists checkout progress. |
| [PayFanout](https://github.com/donapulse/payfanout), MIT | [core 4.5.0](https://registry.npmjs.org/@payfanout/core/4.5.0), 2026-09-30, [Stripe 3.0.2](https://registry.npmjs.org/@payfanout/adapter-stripe-server/3.0.2), 2026-10-01 | Strongest TypeScript comparison candidate. Separate server adapters, capability contract and tests. Short history since July 2026 and one npm maintainer. |
| [Hyperswitch Prism](https://github.com/juspay/connector-service), Apache-2.0 | [0.8.0](https://registry.npmjs.org/hyperswitch-prism/0.8.0), 2026-11-24 | Stateless multi-provider layer with two npm maintainers, native code and about 538 MiB unpacked. Check platform, Node version ranges and token support per provider. No built-in retries. |
| [Medusa Payment](https://github.com/medusajs/medusa/tree/develop/packages/modules/payment), MIT | [2.24.0](https://registry.npmjs.org/@medusajs/payment/2.24.0), 2026-12-14 | Models sessions, captures and refunds. Suitable for existing Medusa applications because the service relies on its framework and transactions. |
| [Orvacon](https://github.com/orvacon/orvacon), MIT | [0.3.0](https://registry.npmjs.org/@orvacon/paykit/0.3.0), 2026-06-22 | Useful capability breakdown in `dist/connector.d.ts`. Four releases over three days, an early interface and documented tests focused on Iyzico. |
| [Payments SDK](https://github.com/aashahin/payments-sdk), MIT | [0.8.0](https://registry.npmjs.org/@abshahin/payments-sdk/0.8.0), 2026-08-02 | Supports PayPal and Stripe among others. Numeric major-unit amounts require conversion. The host deduplicates events. |

### Findings from the code

- The [Stripe adapter](https://unpkg.com/@payfanout/adapter-stripe-server@3.0.2/src/adapter.ts)
  defaults to automatic capture. Set `captureMethod: "manual"` for separate
  authorization. It forwards keys to Stripe and supports payment lookup. It requires
  `stripe ^22.6.2`, so check compatibility separately when comparing with SDK 23.
- [PayFanout server tests](https://unpkg.com/@payfanout/conformance@3.1.0/src/server.ts)
  include key replay and signed payload tampering. Coverage depends on adapter
  fixtures. Simulate response loss after execution and a crash between booking
  persistence and capture scheduling. The project describes Adyen as webhook-driven.
  A common interface cannot assume every provider supports polling.
- In [Medusa](https://unpkg.com/@medusajs/payment@2.24.0/dist/services/payment-module.js),
  `refundPayment_` serializes refunds, checks amounts on key replay and separates
  persistence from provider calls. Hosts can reuse these test cases independently.

[PayKit](https://github.com/getpaykit/paykit) focuses on Stripe billing,
subscriptions and entitlements. Full [Hyperswitch](https://github.com/juspay/hyperswitch)
suits hosts seeking a separate payments platform. Both involve a broader deployment
than an adapter for a single visit.

### Payment methods in Poland

Stripe's [BLIK](https://docs.stripe.com/payments/blik) and
[Przelewy24](https://docs.stripe.com/payments/p24) integrations lack manual capture.
With [PayU Europe](https://developers.payu.com/europe/pl/docs/payment-flows/capture-and-cancel/),
capture depends in part on point-of-sale settings and order status. Verify each
provider separately. [payu-pl 0.0.3](https://registry.npmjs.org/payu-pl/0.0.3)
dates from 2015. The [Przelewy24 SDK](https://github.com/zagi/przelewy24-ts-sdk)
had [one npm release](https://registry.npmjs.org/@zagi_14/przelewy24-ts-sdk)
in May 2026. Neither has sufficient maintenance evidence for a long-term Reserve dependency.

## Other domains

| Need | Candidate | Host recommendation |
| --- | --- | --- |
| Money arithmetic | [Dinero.js](https://dinerojs.com/) [2.0.2](https://registry.npmjs.org/dinero.js/2.0.2), MIT, 2026-03-13 | Useful for splitting and rounding. For one fixed amount, validate the currency and a safe integer. |
| Pricing | [Medusa Pricing](https://docs.medusajs.com/resources/commerce-modules/pricing) [2.24.0](https://registry.npmjs.org/@medusajs/pricing/2.24.0), MIT, 2026-12-14 | Reuse price lists and rules in Medusa stores. A clinic can store a versioned quote in the host. |
| Notifications | [Novu](https://github.com/novuhq/novu), [SDK 3.22.0](https://registry.npmjs.org/@novu/api/3.22.0), 2026-12-14 | Consume Reserve events for multichannel delivery. Requires a managed service or self-hosting. MIT core with some commercial features. |
| Background jobs | [pg-boss](https://github.com/timgit/pg-boss) [12.42.1](https://registry.npmjs.org/pg-boss/12.42.1), MIT, 2026-12-15 | Optional queue for PostgreSQL hosts. Retrying a job still requires a provider operation key. |
| Durable workflows | [DBOS](https://github.com/dbos-inc/dbos-transact-ts) [5.7.0](https://registry.npmjs.org/@dbos-inc/dbos-sdk/5.7.0), MIT, 2026-11-24 | Consider for multiple long-running processes. Start with a journal and the existing job runner for a single visit. |

## Decision criteria after prototyping

Compare the direct SDK and PayFanout on identical scenarios in a simulator, then
in a provider sandbox. Choose PayFanout if it passes and a second required provider
can use the same contract without losing recovery data. Prefer the official SDK for
one provider. Integrate an existing host payment service first when available.

Consider a separate Akari Works library once the same gap recurs outside booking.
Extract a Reserve integration when two independent deployments duplicate the same
booking coordination.
