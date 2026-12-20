# Public API review for Foundations

Keep the 27 entry points for the 1.6 line. The four unused series helpers
already shipped in 1.5.0. Removing them would break named imports. The
[reviewed snapshot](../../packages/contract/public-api.txt) remains the
complete list of names and declarations.

## Compatibility and scope

| Measure | reserve-v1.5.0 | RC1 at b4c3805 | Foundations after configuration work |
| --- | ---: | ---: | ---: |
| Public packages | 11 | 11 | 11 |
| Entry points | 27 | 27 | 27 |
| Runtime exports counted per path | 105 | 106 | 108 |

Compared with the local release tag, all 105 runtime names retain their
paths and JavaScript kinds. The three additions are `waitlistOwnerInTransaction`
in RC1 and `createMovePreview` and `prepareSeriesRequest` in Foundations.
All existing TypeScript export names remain. This comparison does not prove
signature compatibility or replace the upgrade and rollback rehearsal.

The 108 runtime exports resolve to 90 distinct values in a single workspace
installation. Eight core contracts and six extension helpers are shared with
the engine root. Storage shares `ReservationError`, Payload shares
`CatalogCapacityError` with admin, and both SDK subpaths share `ReserveApiError`
with the SDK root. Preserving constructor identity matters for `instanceof`.
Separate installed copies can have different identities.

The snapshot lists 369 TypeScript names counted per entry point. A strict
NodeNext consumer probe accessed each name as a namespace property. All
108 runtime values compiled and all 261 remaining accesses produced the
expected type errors. This distinction matters for `export type *` in the
SDK, recurrence and waitlist. For example, import `seriesOperations` as a
value from the series contracts. The SDK only forwards its type.

## Entry point decisions

Paths omit the shared `@akariworks/` prefix. Counts include re-exports.
The review checked named imports and re-exports in the workspace packages,
examples, tests and experiments. Static references cannot establish external
usage. The audience column describes the intended caller.

| Path | Runtime | Audience | Decision |
| --- | ---: | --- | --- |
| `reserve` | 24 | Hosts | Lead with `createReserve`. Keep the flat engine and reusable factory for scoped integrations. See the [binding lifetimes](./foundations.md#configuration-lifetime). |
| `reserve/admin` | 2 | Catalog operators | Keep catalog writes and capacity errors separate from booking clients. |
| `reserve/extensions` | 7 | Plugin authors | Use this narrower path for `definePlugin`, constraints and delivery errors. |
| `reserve/storage` | 1 | Adapter authors | Keep the 16 type-only names and shared error constructor together. |
| `reserve/series-support` | 17 | Recurrence maintainers | Keep versions aligned. See the dependency review below. |
| `reserve-contracts` | 8 | Transport authors | Canonical route table, validation, normalization and error class. |
| `reserve-contracts/series` | 1 | Transport authors | Share the eight series routes with SDK and handlers. |
| `reserve-contracts/waitlist` | 1 | Transport authors | Share the five queue routes with SDK and handlers. |
| `reserve-sdk` | 2 | Browser and server clients | Keep the base client independent of optional workflows. |
| `reserve-sdk/series` | 2 | Clients | Keep the series client and shared SDK error. |
| `reserve-sdk/waitlist` | 2 | Clients | Keep the waitlist client and shared SDK error. |
| `reserve-postgres` | 3 | Hosts | Keep schema installation, storage creation and transaction ownership explicit. |
| `reserve-payload` | 4 | Payload hosts | Keep collections and storage available for manual setup alongside the plugin. |
| `reserve-payload/series` | 1 | Payload hosts | Load the optional recurrence peer only for series integration. |
| `reserve-payload/waitlist` | 2 | Payload hosts | Retain direct queue access and plugin registration. |
| `reserve-testing` | 2 | Adapter authors and tests | Keep both the reference store and storage contract verifier outside production dependencies. |
| `reserve-booking-window` | 2 | Hosts | The raw policy fits the flat engine. The plugin fits a configured reserve. |
| `reserve-webhooks` | 2 | Hosts and waitlist | Keep the sender reusable outside the core delivery plugin. |
| `reserve-calendar` | 2 | Hosts | Separate the calendar store and snapshot conversion from provider calls. |
| `reserve-calendar/export` | 1 | Hosts | Keep outbound event delivery optional. |
| `reserve-calendar/google` | 1 | Synchronization workers | Isolate Google FreeBusy conversion. |
| `reserve-calendar/microsoft` | 1 | Synchronization workers | Isolate Microsoft schedule conversion. |
| `reserve-calendar/postgres` | 2 | Synchronization workers | Keep schema setup and durable storage optional. |
| `reserve-recurrence` | 11 | Hosts | Keep eight operations, local rule expansion, schema installation and HTTP binding. |
| `reserve-recurrence/adapter` | 1 | Adapter authors | Keep `executeSeries` as the shared journal entry point used by Payload. |
| `reserve-waitlist` | 4 | Hosts | Retain installation, standalone API, HTTP binding and joined owner transaction. |
| `reserve-waitlist/adapter` | 2 | Adapter authors | Payload uses both `bindWaitlist` and `respond`. Revisit the generic response name in a major release. |

## Series dependency review

| Role | Exports | Current consumer |
| --- | --- | --- |
| Local time and recurrence rules | `addDaysToDayKey`, `combineDayKeyAndTime`, `getDayKeyInTimezone`, `isValidDayKey`, `isValidTimezone` | Rule expansion and moves. The clinic example also uses two date helpers. |
| Planning and assignment | `prepare`, `assess`, `assignmentFor`, `ranked`, `snapshot`, `shiftPlan` | Availability, common assignment and creation |
| Request and preview | `prepareSeriesRequest`, `createMovePreview` | Shared configuration and read-only proposals |
| Compatibility candidates | `calendarFacts`, `configure`, `definitions`, `validateTimezone` | No remaining direct imports through this path |

Removing the last four re-exports would reduce this path from 17 names to
13 and the total from 108 to 104. The engine still needs the implementations.
Keep them for 1.x and avoid introducing new direct consumers. Before a major
release, verify the migration using a consumer built from the older archive.
For a former adapter assembling options manually, the replacement is a
request prepared once per operation. It does not replace general date
validation or standalone definition inspection.

## Follow-up for package boundaries

- Review the six planning imports together. A smaller interface is useful
  only if it preserves candidate ordering, lock acquisition, buffered
  occupancy and calendar coverage without copying engine rules.
- Keep the root contract aliases for 1.x. Waitlist now imports validation
  helpers from its existing contracts dependency on the research branch.
  See the [package review](./api-core.md#package-decisions). Removing aliases alone saves no implementation.
- Review `Edit` and `Replay` in the recurrence adapter declaration before
  changing its type surface. Both appear in the snapshot through the
  ambient declaration file. Explicit exports can clarify which helpers
  adapter authors should rely on.
- Retain `capacityConflicts` for direct catalog analysis. The engine uses it
  internally through admin. A [public import test](../../packages/contract/architecture.test.js)
  now covers expired rows, touching intervals and resource filtering.
