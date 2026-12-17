[![AKARI Works — Reserve](assets/reserve-banner.svg)](https://akariworks.dev/reserve/)

Headless TypeScript booking engine for multi-step visits, shared resources and transactional checkout.

[Documentation](https://akariworks.dev/reserve/) · [Playground](https://akariworks.dev/reserve/playground/) · [AI & Agents](https://akariworks.dev/ai/#reserve-booking)

```sh
npm install @akariworks/reserve@1.6.0
```

[Quick start](./docs/getting-started.md) · [Guides](./docs/README.md) · [Packages](./packages/README.md) · [HTTP and SDK](./docs/rest-api.md) · [Changelog](./CHANGELOG.md)

Reserve 1.6.0 adds [confirmation deadlines](./packages/integration.md#limit-the-time-to-confirm-a-booking) and [transactional waitlist acceptance](./packages/waitlist/README.md#accept-an-offer-in-the-host-transaction). [Upgrade all writers](./packages/integration.md#moving-to-160) before enabling `pendingMs`.

Reserve includes two experimental integrations. The [calendar package](./packages/calendar/README.md) connects Google Calendar and Outlook. The [shared Payload adapter](./docs/payload.md) supports Payload 3.86 and 4 beta. Existing plugin users should review the [migration guide](./docs/legacy.md).

The [series API](./docs/recurrence.md) adds recurring bookings and individual exceptions. Use matching local builds to try the clinic demo.

The [waitlist package](./packages/waitlist/README.md) adds timed offers, flexible start windows and signed notifications. Use matching versions of all Reserve packages.

## Two tabs, one room

Two tabs try to hold the same 09:00 slot. One gets the hold and the other receives `slot_taken`. If the confirmation response gets lost, retrying the same conversion with the same key returns the original booking ID.

<a href="https://akariworks.dev/reserve/playground/">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="assets/booking-retry-demo.png">
    <img src="assets/booking-retry-demo.gif" width="480" alt="Two tabs compete for one room. Tab A gets the hold and retries confirmation. Both responses show the same booking ID.">
  </picture>
</a>

## Development

Use Node 24.22.3 or later on the 24.x line. The private root delegates to the eleven npm workspaces under packages, the isolated Payload 3 fixture and the [site](./website/README.md).

```sh
npm run setup
npm test
npm run demo:clinic
```

Use `npm run docs` for a local preview and `npm run check:docs` for website checks. See [release procedures](./packages/RELEASING.md).

## License

[MIT](./LICENSE). Built on [elghaied/payload-reserve](https://github.com/elghaied/payload-reserve). Earlier releases and pull requests are in the [original fork](https://github.com/wojtowicz-artur/payload-reserve).
