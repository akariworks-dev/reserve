# Development

Guide for contributors and local development of the plugin itself.

See the [booking engine architecture proposal](./architecture/README.md) (in Polish) for the analysis, measurements and migration plan.

## Prerequisites

- Node.js `^18.20.2` or `>=20.9.0`
- pnpm `^9` or `^10`

## Commands

```bash
pnpm dev                    # Start dev server (needs DATABASE_URL pointing at a MongoDB replica set)
pnpm build                  # Build for distribution
pnpm test:int               # Run integration tests (Vitest)
pnpm test:e2e               # HTTP checkout against an isolated SQLite dev server
pnpm test                   # Both test suites
pnpm lint                   # ESLint check
pnpm typecheck              # TypeScript across the plugin and test harness
pnpm lint:fix               # ESLint auto-fix
pnpm dev:generate-types     # Regenerate payload-types.ts after schema changes
pnpm dev:generate-importmap # Regenerate the native Payload import map
bash scripts/check-package.sh # Check the built tarball after pnpm build
```

## Project structure

- `src/domain` contains deterministic time, schedule, allocation, capacity and status rules.
- `src/application` coordinates offers, plan checks, idempotent commands and event dispatch through typed ports. `tsconfig.application.json` checks this layer without Payload.
- `src/adapters/payload` reads the catalog and occupancy, locks resources and consumes holds.
- `src/collections` and `src/hooks` define the Payload schema and protect writes.
- `src/endpoints` adapts HTTP requests. `src/services` retains public helper entry points.
- `src/api.ts` and `src/contracts.ts` expose client methods and wire types.
- `dev` hosts the Payload test application, fixtures, Vitest suite and Playwright HTTP test.

Run `MT=1` to enable the multi-tenant development harness. Use disposable databases for tests.

### Type checking

`pnpm typecheck` first compiles the domain with ES2022 only and the HTTP client with ES2022 and DOM types. [The domain project](../tsconfig.domain.json) and [the client project](../tsconfig.api.json) use explicit source lists, `noResolve` and no ambient package types. A new helper used by either project must be included in the appropriate list. Keep Payload, Node.js and framework dependencies in adapters.

The test harness builds several Payload configurations, including installations with different collection names and SQL IDs. Generated types stay local to the dev app. `pnpm typecheck` checks the source and tests against the generic Payload contract. After `pnpm build`, `bash scripts/check-package.sh` compiles a separate consumer that binds the generated schema to Payload and loads the package from the tarball.

## Key Conventions

- **ESM throughout** — `"type": "module"` in package.json. Use `.js` extensions in import paths even for TypeScript files.
- **Prettier** — single quotes, no semicolons, trailing commas, 100-char line width.
- **Dependencies** — `payload ^3.86.0` is the only peer. React and Next support the local Payload harness.
- **TypeScript strict mode** — `tsc` emits declarations and SWC compiles the JavaScript.
- **Object property ordering** — alphabetically ordered (enforced by `perfectionist/sort-objects`). Note: `id` is treated as a top group and sorts before all other keys.

---

## Running the test suite against every adapter

The integration suite defaults to an in-memory MongoDB replica set. Run it against Postgres or SQLite with an env var — no code changes needed:

```bash
# Postgres — point PG_URL at a real, empty database
PG_URL="postgres://user:password@localhost:5432/reserve_test" CI=true pnpm test:int

# SQLite — in-memory by default
SQLITE=1 CI=true pnpm test:int
```

Use an empty PostgreSQL database for each run. The same concurrency and capacity assertions run on all adapters. The SQLite command queue covers a single adapter instance. See [Concurrent Bookings](./concurrency.md).

The `bufferFor error trace` skip manufactures a dangling reference via `context.skipReservationHooks` to exercise a code path that the delete guard makes structurally unreachable on a schema-enforced SQL database, so the scenario is MongoDB-only by construction.

---

## Contributing and Releasing

This project uses [Changesets](https://github.com/changesets/changesets) for versioning and changelogs.

When making a change that should appear in the release notes, run:

```bash
pnpm changeset
```

This prompts for the semver bump type (patch/minor/major) and a summary. Commit the generated changeset file with your PR.

**Releasing:**

```bash
pnpm changeset:version   # consume changesets, bump version, update CHANGELOG.md
# then fix the new CHANGELOG heading to `## [X.Y.Z] - YYYY-MM-DD` (the release workflow extracts it)
git add -A && git commit -m "chore: release v<version>"
git tag v<version>
git push && git push --tags
```

The GitHub Action will create a release with the changelog content and publish to npm.

---

← [Advanced](./advanced.md) | ↑ [Back to README](../README.md)
