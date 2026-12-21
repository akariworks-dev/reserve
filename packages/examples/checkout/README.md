# A first checkout with the published packages

Use Node.js 24 and a new folder **outside the Reserve repository** for each
host. Copy `visit.ts` and the selected entry file there. Start a fresh local
PostgreSQL database named `reserve_contract` for each run. These examples
create tables and Payload pushes a development schema. Never use a shared
database. Set `RESERVE_TEST_PG` to its local URL using 127.0.0.1.

```sh
npm init -y
npm pkg set type=module
npm pkg set private=true --json
npm install --save-exact @akariworks/reserve@1.10.0
```

## Node and PostgreSQL

Copy [native.ts](native.ts) and [visit.ts](visit.ts).

```sh
npm install --save-exact @akariworks/reserve-postgres@1.10.0 pg@8.20.0
node native.ts
```

## Payload and the SDK

Copy [payload.ts](payload.ts) and [visit.ts](visit.ts). Use either
`3.97.0` or `4.0.0-beta.15` for both Payload packages.

```sh
version=3.97.0
npm install --save-exact @akariworks/reserve-payload@1.10.0 @akariworks/reserve-sdk@1.10.0 "payload@$version" "@payloadcms/db-postgres@$version" graphql@16
node payload.ts
```

The SDK sends requests directly to the configured Payload handlers through
a local fetch implementation. No web server is exposed. The fixed identity
is only for this fixture. In a real application authenticate the request
and authorize each operation before returning a scope and principal.

Both hosts use the same search, hold and conversion. The example verifies
that retrying conversion returns the same receipt and reads the current
revision. Expect one pending booking at revision 2. Confirmation is a
separate server decision. The sample appointment is on January 5, 2032 UTC.
