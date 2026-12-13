# Releasing the reservation engine

The package is `@wojtowicz-artur/reservation-engine`. Its source is [wojtowicz-artur/reservation-engine](https://github.com/wojtowicz-artur/reservation-engine). The historical `payload-reserve` package and its npm tags are independent. The Payload server plugin still exports `payloadReserve`. The frontend SDK uses `@wojtowicz-artur/reservation-engine/api`.

## Test a release candidate locally

Run from the repository root with Node 22 and pnpm 9.15.9.

```bash
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm build
bash scripts/check-package.sh /tmp/reservation-engine.tgz
node scripts/release.mjs v5.0.0-rc.1
node scripts/release.mjs v5.0.0-rc.1 --notes
npm publish /tmp/reservation-engine.tgz --tag rc --access public --dry-run
```

The package check installs the archive in an offline SDK consumer without Payload and checks server exports and declarations with the project's Payload installation. It also checks the migration templates and the absence of the removed UI exports. Install the same tarball in a staging host with `pnpm add /tmp/reservation-engine.tgz` and exercise checkout against a migrated database copy.

## Versioning

The repository is in Changesets prerelease mode. `5.0.0-rc.0` records the internal headless changes. `5.0.0-rc.1` adds the SDK and policy contract. A changelog entry does not indicate publication.

- Add changes with `pnpm changeset`. To prepare another candidate run `pnpm changeset:version` and review the resulting manifest, prerelease state and changelog in a PR.
- To prepare the stable release run `pnpm exec changeset pre exit` followed by `pnpm changeset:version`. Review the stable version, upgrade steps and changelog before tagging.
- Package versions, the adapter contract version and the existing `/reserve/v2/book` command are versioned separately. Within adapter version 1, keep existing fields and meanings compatible. Make new fields additive. Breaking contract changes require a new protocol version.

## Publishing

Before creating a release tag, confirm that the npm account or organization controls `@wojtowicz-artur`. A GitHub username alone confers no npm permissions. Configure npm trusted publishing for owner `wojtowicz-artur`, repository `reservation-engine` and workflow `release.yml`. If npm requires the package to exist before that binding can be set, an authorized maintainer must bootstrap the first scoped release from the reviewed archive with the `rc` dist-tag. Do not retry publication of a version already on npm.

Pushing a matching `v<package version>` tag invokes the [release workflow](../.github/workflows/release.yml). It checks the package identity, tag and changelog, packs and tests one archive, publishes that archive with provenance, then creates the GitHub release. RC versions use the `rc` channel and are marked as prereleases. Stable versions use `latest`. Pull requests test the release preflight without publishing.

↑ [Documentation index](./README.md)
