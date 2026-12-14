# Booking lifecycle and retries

Use a distinct key for each intended change. Persist the key and input before calling the server. After a network timeout retry the same input with the same key and identity. A receipt can predate later changes. Read the current booking before editing it.

```js
const current = await api.bookings.get({ id })
const move = { id, revision: current.revision, startTime: proposedInstant }
const preview = await api.bookings.previewReschedule(move)
if (accepted(preview)) await api.bookings.reschedule({ ...move, key: moveKey })
```

A preview leaves the original resources occupied. The move checks availability again and commits the replacement together. On a revision conflict, reload the booking and obtain a fresh decision.

For a pending visit call `bookings.confirm({ id, revision, key })` with an authorized identity. To cancel, use `bookings.cancel` with the latest revision and a separate key. Queue notifications through [committed events](../packages/integration.md#consume-committed-events).
