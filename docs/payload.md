# Payload CMS

**Experimental.** The shared adapter in Reserve 1.3.0 supports Payload 3.86.0 and 4.0.0-beta.14 with matching PostgreSQL or SQLite packages. Payload 3 support starts with RC6. The previously published 1.2.0 and RC5 adapter packages target Payload 4.

For recurring bookings, follow the [1.4 series plugin guide](./recurrence.md#payload-3-and-4) using matching development packages.

In an existing Payload app with a matching SQL adapter, install the engine and shared adapter.

```sh
npm install @akariworks/reserve@1.3.0 @akariworks/reserve-payload@1.3.0
```

For a source build, run `npm run setup` and `npm run pack:local` from the repository root. Install the matching local archives for contracts, engine and payload together in a host with one CMS version. Use a fresh database for each major version.

```ts
import { reservationPlugin } from '@akariworks/reserve-payload'

const plugin = reservationPlugin({
  collectionPrefix: 'clinic',
  layout: 'indexed',
  authorize: async (req, operation, input) => {
    if (!req.user) return null
    return authorizeClinicMember(req.user, operation, input)
  },
})
```

Add the plugin to the host's plugins array. Implement `authorizeClinicMember` to check membership, operation and resource permissions. Return a verified scope and principal or null. Use the same prefix and layout for server provisioning. Set `serialize: true` for single-process SQLite.

The plugin registers seven hidden collections and HTTP handlers. Direct client CRUD is denied. Build admin views against authorized commands. For host transactions use `createLocalReq({}, payload)` on 3 and `createPayloadRequest({ payload })` on 4. Pass the active request to storage and roll back the host transaction on failure.

See [server provisioning](../packages/README.md#payload-4-integration) and [migration from the old plugin](./legacy.md).
