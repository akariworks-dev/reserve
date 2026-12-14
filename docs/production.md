# Production checklist

- Authenticate each request. Resolve the scope, principal and any delegation on the server. Check service and resource access before dispatch.
- Use one writer model for each calendar. Test competing holds, repeated commands, rollbacks and catalog updates against the actual database.
- Store command keys across timeouts. Configure expiry and cancellation rules. Exercise both sides of daylight saving transitions.
- Run an outbox worker per configured consumer. Alert on stopped deliveries, oldest pending work and repeated failures. Review [queue health](../packages/integration.md#inspect-queue-health).
- Refresh required calendars outside checkout. Exercise expired credentials, throttling and partial responses. Test real provider accounts before enabling export.
- Take a database backup and [rehearse a restore](../packages/README.md#rehearse-a-postgresql-restore). Reconcile outstanding deliveries before resuming workers.
