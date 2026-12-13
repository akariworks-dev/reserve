# Slot Holds

A hold saves a slot while a customer checks out. Closing the tab leaves the hold active until it expires. To free the slot sooner, release the hold with its token.

## One slot, two people

In the [meeting room demo](../website/README.md#booking-demo), you get 30 seconds. On your server the default is 10 minutes once you enable holds.

1. You hold 10:30. The server returns a token and an expiry time.
2. A second customer tries to hold the same room for 10:30. With capacity set to one booking, the server returns `409 slot_taken`.
3. You can book with your token or release it. If you let the hold expire, the slot becomes available again.

## Turn on holds

```typescript
payloadReserve({
  slotHolds: {
    enabled: true,
    includeRequiredResources: true, // opt into a shared claim for required pools
    ttlMinutes: 10, // default; how long an unconverted hold blocks its slot
    requireAuth: false, // default; true refuses anonymous callers with 401
    maxActivePerCustomer: 5, // default; unexpired holds one signed-in customer may hold (false = no cap)
  },
})
```

Holds are disabled by default. When enabled each claim blocks the same capacity and buffers as a reservation. The simplest claim covers one resource and one interval. Enable the options below to cover required pools or multiple stages. Expired claims are ignored and swept opportunistically.

For a flexible service send `endTime` on both the hold and booking. For HTTP holds the TTL starts after the availability checks. `ttlMinutes` must represent at least one millisecond. Use the returned `expiresAt` for checkout and check it again before submitting. Network delay and later catalog changes can still prevent conversion.

| Method | Path | Body | Response |
|---|---|---|---|
| POST | `/api/reserve/hold` | `{ resource, service, startTime, endTime?, guestCount?, items? }` | `201 { token, expiresAt }`; `409 { error: 'slot_taken' \| 'resource_inactive' \| 'service_inactive' \| 'outside_schedule' \| 'service_not_offered' }` when the slot genuinely isn't available; `409 { error, retryable: true }` when lock contention outlived the retry budget; `404 { error: 'service_not_found' \| 'resource_not_found' }`; `400 { error: 'invalid_window', detail }` for a start in the past or a `flexible` window outside `[duration, maxFlexibleDuration]`; `400` for a missing or unparseable field; `401 { error: 'authentication_required' }` for an anonymous caller when `slotHolds.requireAuth` is on; `429 { error: 'hold_limit_reached', detail }` when a signed-in customer already has `slotHolds.maxActivePerCustomer` unexpired holds |
| POST | `/api/reserve/hold/release` | `{ token }` | `200 { released: 0 \| 1 }` — `200` even for an already-released or expired token (idempotent); `400 { error: 'token is required' }` for a missing or non-string token, `400 { error: 'Invalid JSON body' }` for an unparseable body |

Send the token as `holdToken` with `POST /api/reserve/book`. Conversion requires a transaction and an active hold matching the resource, service, interval and guest count of a booking item. Invalid or expired claims return 409. A failed booking rolls back the conversion. By default a hold protects the primary resource and additional required resources are checked at booking time.

## Hold required resources together

Enable `slotHolds.includeRequiredResources` when a service needs a staff member and a shared pool, such as a treatment room or a piece of equipment. One call to `/reserve/hold` then locks the primary resource and every distinct ID in `service.requiredResources` in a stable order. Each resource must have capacity and pass the configured schedule and activity checks. The group occupies one hold against the customer's limit.

The server snapshots the additional resource IDs in `reservation-holds.items[]`. All members share the service, interval, guest count, token and expiration. Each pool applies its own capacity mode. Two different workers who both need the last chair cannot take simultaneous holds for it. One release frees the entire group. If any held allocation is missing from the final booking, conversion returns HTTP 409 and the claim remains active until release or expiry. Additional booking items are still independently validated. Arbitrary multi-service itineraries with different windows are outside this hold mode.

## Hold an itinerary

Set `slotHolds: { enabled: true, multiStage: true }` to accept `items` in the same format as a [booking command](./booking-commands.md). This also enables required resource claims. With the option off, supplying `items` returns HTTP 400. Each stage can have a different service, party size and interval. Supply end times for flexible services.

```ts
const plan = {
  resource: 12, service: 3, startTime: '2037-01-05T10:00:00Z',
  items: [{ resource: 27, service: 9, startTime: '2037-01-05T14:00:00Z', guestCount: 2 }],
}
const { token } = await api.hold(plan)
const receipt = await api.bookOnce(checkoutKey, { ...plan, holdToken: token })
```

For a nonempty array the server expands all stages, checks schedules and capacity, and stores each allocation, including the primary, in one transaction. A gap between stages remains available. A conflict at any stage prevents the entire claim. Conversion requires exactly the same allocations, including required pools, service IDs, guest counts and intervals. If the catalog changes the plan, release and reacquire it. One expiry or release frees all stages. A request without stages uses the single-window flow. Slot listings still search a single service window.

## Deployment

Grouped holds add an optional array with indexed resource relationships. Multi-stage holds also add service, start, end and guest count fields to each row. Generate and review the host's schema migration before switching on the endpoint and enable transactions. Stop issuing holds while updating all writers and readers. Let prior claims expire or release them before cutover. A legacy row with no items continues to occupy only its original resource. Drain grouped claims before reverting to a version that reads only the primary resource.

**The hold token is a bearer secret, and the collection is closed to the REST API entirely** — `create`, `read`, `update` and `delete` all return `false`, so `GET /api/reservation-holds` is denied for every caller including admins. Anyone who can read a live token can release someone else's hold or book their slot with it, and `admin: { hidden: true }` hides only the nav link, not the route. The plugin's own reads and writes reach the collection through the Local API privileged, so nothing internal depends on those rules. **Under `multiTenant`, list the holds slug in the multi-tenant plugin's own `collections` option** alongside the scheduling collections — the boot diagnostic warns if you don't.

**Anonymous holds must be rate-limited at your edge (4.1.3).** A hold is free to take and needs no login by default, so a script could hold every future slot of a resource and re-hold each one as it lapsed, keeping the schedule unbookable for as long as it ran — no data exposed, self-healing the moment it stops, but a real availability hole (reported privately by an external researcher against 4.1.1). The plugin gives you two knobs and is honest about the third: `slotHolds.maxActivePerCustomer` (default 5) caps what one signed-in customer can hold at once; `slotHolds.requireAuth` closes the endpoint to anonymous callers entirely, at the cost of the pre-account checkout flow holds were built for; and **per-IP throttling is your proxy's or middleware's job** — a Payload handler sees no trustworthy client address, so the plugin does not pretend to. If you keep anonymous holds, put a rate limit on `POST /api/reserve/hold` before you go live.

All three endpoints `/api/reserve/availability`, `/api/reserve/slots` and `/api/reserve/resource-availability` count unexpired holds and their buffers as busy.

---

↑ [Back to README](../README.md)
