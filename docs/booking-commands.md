# Retry-safe booking commands

You hit **Book**. Nothing happens. So you do what any reasonable person would do and hit it six more times. Give every attempt the same checkout key so a retry can return the original reservation ID.

Enable `POST /api/reserve/v2/book` and generate one key per checkout. Reuse the same booking and `Idempotency-Key` on every retry. The server checks authorization again before returning the original receipt.

## Enable the endpoint

```ts
import { payloadReserve } from '@wojtowicz-artur/reservation-engine'

const reservations = payloadReserve({
  bookingCommands: {
    // Single-store example for signed-in customers.
    authorize: ({ req }) =>
      req.user?.collection === 'customers' ? { scope: 'store' } : null,
  },
})
```

Omitting `bookingCommands` leaves the schema and endpoints unchanged. The legacy `/reserve/book` route keeps its existing body-level `idempotencyKey` and duplicate validation. Keep each checkout on one route throughout its lifetime.

The callback receives `req` and a copy of the validated `booking`. Return `null` to refuse a request. Derive a stable `scope` from trusted host state. The server additionally includes the authentication collection and user ID in the key. For anonymous checkout provide a stable `guestSession` from a verified server session. Never use a client-supplied ID, contact detail or the idempotency key as that identity.

For tenant-scoped reservations the callback must also return `tenant` in the shape of the configured relationship, including an array for a many-valued field. Check membership and access to all requested resources, services, required pools and customers in host policy. The endpoint also probes tenant membership for signed-in users. The body cannot set the tenant. A scoped collection without a verified tenant is rejected.

## Call from an external adapter

```ts
import { createReserveApi } from '@wojtowicz-artur/reservation-engine/api'

const api = createReserveApi()
const checkout = {
  key: crypto.randomUUID(),
  booking: { resource: 7, service: 3, startTime: '2035-02-05T10:00:00Z' },
}
// Keep the checkout in protected session state until the outcome is known.
const receipt = await api.bookOnce(checkout.key, checkout.booking)
```

Use one key per intended booking. Keys are 1–128 ASCII letters, digits, dots, underscores, colons or hyphens. The client makes one request per call. Allow the `Idempotency-Key` header in CORS settings if the adapter runs on another origin.

The request requires `resource`, `service` and `startTime`. Optional fields are `endTime`, `guestCount`, `items`, `guest`, `customer`, `notes` and `holdToken`. Items require a resource and may override service, start, end and guest count. Use ISO instants with an explicit offset. Object key order and equivalent time offsets are normalized. Item order is significant. The server rejects unsupported fields and limits the item count to `maxPublicItems`.

| Result | Meaning |
| --- | --- |
| 201 | The command committed a new booking. |
| 200 | The original receipt was recovered. `Idempotency-Replayed` is `true`. |
| 400 | Check the key, request shape and booking rules. |
| 403 | The caller lacks permission or a verified scope. |
| 409 `idempotency_conflict` | This key was used with different input. Reconcile the original checkout before starting another. |
| 409 `hold_unavailable` | The supplied claim cannot be converted. |
| 409 `write_conflict` | The retry budget was exhausted. The caller can retry with the same key and body. |
| 503 `calendar_unavailable` | A required calendar read failed. Retry with the same key and body. |
| 503 `transaction_required` | Configure a transactional database. |

Both responses contain `id`, `startTime`, `endTime` and the creation-time `status`. New receipts also include the original `revision` when [versioning](./reliability.md) is enabled. Query the reservation separately for its current state. After a network failure reuse the original key, body, session and scope, even if a submitted hold has since expired. Generating a new key can create another booking.

## Storage and deployment

The private collection defaults to `reservation-commands`. Override it with `bookingCommands.slug`. Generate and review the host's schema migration before enabling traffic. Verify the unique index on `keyDigest` on every database. Use a MongoDB replica set, PostgreSQL, or transactional SQLite with a single writer. A command first claims the index, then creates the reservation and stores its receipt on the same Payload transaction.

The ledger stores a digest of the scoped key, an HMAC of the validated input and the minimal receipt. Client keys, guest contact details and hold secrets are absent from this collection. Rotating the Payload secret makes old intent digests fail the equality check. Reconcile outstanding checkouts before rotation. Keep the ledger through rollback and restore it with the reservations. Records have no automatic expiry. Deleting a record permits the same command to execute again.

Database rollback cannot undo a payment or email sent by a host hook. Use the [outbox](./reliability.md) with an idempotent receiver for external side effects.
