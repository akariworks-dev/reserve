# Payload CMS

**Experimental.** The adapter supports exactly two Payload releases. Use the same version for the CMS and your database adapter.

| Payload | PostgreSQL | SQLite |
| --- | --- | --- |
| `payload@3.97.0` | `@payloadcms/db-postgres@3.97.0` | `@payloadcms/db-sqlite@3.97.0` |
| `payload@4.0.0-beta.15` | `@payloadcms/db-postgres@4.0.0-beta.15` | `@payloadcms/db-sqlite@4.0.0-beta.15` |

Reserve 1.8.0 narrows the peer versions accepted by the adapter. If you use an older Payload release, upgrade the CMS and SQL adapter together before updating Reserve.

For recurring bookings, follow the [series plugin guide](./recurrence.md#payload-3-and-4) using matching 1.10.0 packages.

In an existing Payload app with a matching SQL adapter, install the engine and shared adapter.

```sh
npm install @akariworks/reserve@1.10.0 @akariworks/reserve-payload@1.10.0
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

The standard plugin registers seven hidden collections and 13 booking routes. Direct client CRUD is denied. Build admin views against authorized commands.

Forward the SDK's `Content-Type: application/json` header in custom transports.
Missing or unsupported types return 415. An unreadable JSON body returns
400 `invalid_json`. See [HTTP errors and authorization order](../packages/integration.md#how-operations-run).

## Optional plugins

- For [recurring bookings](./recurrence.md#payload-3-and-4), replace `reservationPlugin` with `reservationSeriesPlugin`. It includes the booking routes and adds eight routes and one private series collection.
- For [waitlists](../packages/waitlist/README.md#payload-3-and-4), add `waitlistPlugin` once alongside either plugin. It adds five routes and one private waitlist collection. Run the worker separately.

Use the same collection prefix, layout and booking rules across plugins. Migrate the additional collections before enabling traffic and include them in backups.

## Host transactions

For host transactions use `createLocalReq({}, payload)` on 3 and `createPayloadRequest({ payload })` on 4. Pass the active request to storage and roll back the host transaction on failure.

See [server provisioning](../packages/README.md#payload-4-integration) and [migration from the old plugin](./legacy.md).
