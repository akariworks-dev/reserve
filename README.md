# Reservation Engine

Reserve checks availability, holds capacity during checkout and books multiple resources together.

| Choose a starting point | Installation | Next step |
| --- | --- | --- |
| [Standalone TypeScript engine](./packages/README.md) · 1.2.0 | `npm install @akariworks/reserve@1.2.0` | [Connect PostgreSQL or experimental Payload 4](./packages/integration.md) |
| [Payload 3 plugin](./docs/getting-started.md) · 5.0.0-rc.1 | Install the [plugin archive](./website/public/releases/reservation-engine-5.0.0-rc.1.tgz) in a Payload 3.86+ app | [Connect your calendar](./docs/adapters.md) |

Keep the two installations separate. Before moving an existing calendar, review the [migration steps](./packages/integration.md#moving-to-120) and [historical import](./packages/integration.md#import-historical-claims). Only one system should accept bookings for the same resources.

[Reserve on npm](https://www.npmjs.com/package/@akariworks/reserve) · [Install the server or browser SDK](./packages/integration.md#install-from-npm) · [Source for 1.2.0](https://github.com/akariworks-dev/reserve/tree/reserve-v1.2.0)

## Calendar preview · 1.3.0-rc.5

The [calendar package](./packages/calendar/README.md) imports busy time outside
checkout and can mirror confirmed bookings to Google Calendar and Outlook. Use the [candidate archives](./packages/integration.md#calendar-preview)
to try it. The npm instructions above target stable 1.2.0.

## Try the standalone engine

Use Node 24.22.3 or later in the 24.x line. From the repository root run

```sh
cd packages
npm ci
npm run demo:clinic
```

Open [the clinic demo](http://127.0.0.1:4300) in two browser sessions. Book a consultation and scan in one, use **Zmień termin** to move both steps, then check availability in the other. The default demo uses in-memory data. The [PostgreSQL clinic](./packages/README.md#clinic-with-postgresql) keeps visits and sessions across restarts.

## Documentation

[Reserve documentation](https://akariworks.dev/reserve/) · [Standalone engine](https://akariworks.dev/reserve/engine/) · [Payload 3](https://akariworks.dev/reserve/getting-started/)

- [Guide index](./docs/README.md) covers both installation paths and the Payload 3 reference.
- [Architecture](./docs/architecture/README.md) explains the module boundaries and transaction model in Polish.
- [Website](./website/README.md) explains how to build and check the searchable guides.
- [Plugin development](./docs/development.md), [release process](./docs/releases.md) and [changelog](./CHANGELOG.md) cover the root package.

## License

[MIT](./LICENSE). Built on [elghaied/payload-reserve](https://github.com/elghaied/payload-reserve). Earlier releases and pull requests are in the [original fork](https://github.com/wojtowicz-artur/payload-reserve).
