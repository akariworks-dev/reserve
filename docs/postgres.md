# PostgreSQL storage

Use the native adapter for a server that owns its PostgreSQL connection. Use the Payload adapter when a CMS request needs to share the transaction.

1. Install the [matching engine, adapter and driver](../packages/integration.md#install-the-reserve-packages).
2. Follow the [native setup](../packages/README.md#native-postgresql). Provision the schema before serving requests and reuse the pool across requests.
3. [Synchronize the catalog](../packages/integration.md#synchronize-the-catalog) for each trusted scope. Rehearse conflicting requests from independent sessions.
4. Before upgrading, [compare planner decisions](../packages/README.md#check-a-postgresql-upgrade) and verify a restore on an isolated database.

For a disposable store, see the [in-memory quick start](./getting-started.md).
