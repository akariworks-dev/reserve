# Temporary holds

Search returns a proposal. Call `holds.create` with the selected plan and a unique key when checkout begins. Store the returned ID, revision and expiry. Show a countdown using the server expiry. Reload availability after expiration.

## One slot, two people

A second visitor can see a stale result. If the first hold consumes the remaining capacity, the competing write fails with `409 slot_taken`. Refresh the choices and let the visitor pick another time.

```js
const hold = await api.holds.create({ key: holdKey, plan: offer.plan })
const identity = { id: hold.id, revision: hold.revision }
if (abandoned) await api.holds.release({ ...identity, key: releaseKey })
else await api.holds.convert({ ...identity, key: checkoutKey })
```

Persist each key before sending its command. Conversion consumes the stored hold. Follow the [booking lifecycle](./booking-commands.md) for confirmation and moves.
