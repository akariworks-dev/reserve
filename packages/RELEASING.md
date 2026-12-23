# Standalone Reserve releases

Run these commands in `packages/` with Node 26.13.1 or later
and npm 12.2.3. The private repository root delegates to this workspace.

The ten workspaces share a version. Record changes with `npm run changeset`.
Use the following procedure to promote the reviewed RC to a stable source
release. npm publication, Git tags and deployment are separate actions.

## Rehearse the 2.0 packages

With dependencies installed,
run `npm run pack:trial` from this directory. This builds the workspaces
and packs all ten archives into a temporary directory, preserving
the release archives and checksums in `packages/dist`. The rehearsal
does not upload packages or change versions.

The standalone checks cover browser and server consumers. Two additional
temporary applications install the local archives with the supported
Payload versions and verify their integrity against the npm lockfile.
They import every public entry point and compile the four current
consumer fixtures with `skipLibCheck` on both Payload hosts.
These checks use the workspace TypeScript compiler. Run the separate
database suites for persistence and transaction behavior.

## Source tags and release notes

Use annotated `reserve-vX.Y.Z` or `reserve-vX.Y.Z-rc.N` tags for the standalone
engine. The original source milestones are 1.0.0 (c23c454), 1.1.0 (03400e3)
and 1.2.0 (71ecebf). These tags preserve the package names at each milestone.
Keep historical `v*`, `relax-v*` and `reserve-0.2.2` references unchanged.
The previous plugin is archived on `legacy/payload3-v5`.

From a full checkout of main with tags fetched, run:

```sh
git fetch origin --tags
node tags.mjs --latest
node tags.mjs "reserve-v$(node -p "require('./engine/package.json').version")"
```

The first Node command selects the highest stable engine version reachable
from HEAD. The second checks all ten current manifests and prints only their
matching Changesets entries. Run the latter on the release checkout before
tagging. Future engine tag pushes run read-only verification and put these notes
in the Actions summary. For a GitHub Release, use the reviewed notes and
mark RCs as prereleases. Reserve Latest for a stable engine release.
Unfiltered git describe and GitHub's Tags view still include historical tags.

## Promote the last RC

1. Preserve all ten tested candidate archives and their `SHA256SUMS` in a
   separate directory. Verify them there with `sha256sum --check SHA256SUMS`.
   Confirm the candidate commit and review any pending changesets.
2. While the standalone workspace is in RC mode, run the following once.

   ```sh
   npm run changeset -- pre exit
   npm run version:packages
   npm install --package-lock-only
   ```

   Review the removal of `packages/.changeset/pre.json` and the consumed
   changesets. Keep `packages/.changeset/config.json`. Check the stable
   version, internal dependencies, lockfile, release notes and examples.
3. Build from a clean install. For a promotion, set `RC_DIR` to the directory
   containing the verified candidate archives and `RC_VERSION` to their exact
   version without the tag prefix.

   ```sh
   npm ci
   npm test
   npm run pack:local
   (cd dist && sha256sum --check SHA256SUMS)
   node contract/compare-rc.ts "$RC_DIR" "$RC_VERSION"
   ```

   The [archive check](./contract/compare-rc.ts) compares the file lists,
   manifests, runtime, declarations and licenses of both sets. Only the
   README files and release versions in the manifests may differ. Investigate
   any mismatch before promotion. `npm test` also checks the reviewed
   [public API](./contract/public-api.txt) and HTTP contract.
4. Run the [PostgreSQL upgrade and SDK checks](./README.md#check-a-postgresql-upgrade)
   against the candidate installation. Verify the standalone CI and site checks
   on the release commit. Distribute only files listed in the new checksum file
   since a local `dist/` may still contain previous versions.

## Direct publication with Trusted Publishing

For stable releases, merge the tested commit to main and push an annotated
`reserve-vX.Y.Z` tag on that exact commit. Before main advances, dispatch
**Publish Reserve** on main with the exact version, channel `stable` and the
default dry run. Verify its tests and archive summary. Publish the GitHub
Release with the tested tarballs and SHA256SUMS at the root of
`reserve-vX.Y.Z.zip` and the same SHA256SUMS as a separate asset.
Then dispatch the same
inputs with dry run disabled. This publishes all ten packages to `latest`
without individual npm approvals. RC publication runs automatically after
the GitHub prerelease succeeds and uses `next`.

The workflow checks the tag against the workflow commit and verifies the
archive checksums before publishing. Only the publish job requests an OIDC
token. The job publishes the verified tarballs with provenance, contracts
first, then checks every registry integrity value and distribution tag.
The publish job waits up to 15 minutes for registry metadata and downloads.
It checks each tarball against the SHA-512 of the tested archive. A delayed
response only retries reads. A checksum mismatch stops the job immediately.

To repeat just the read-only verification from a tagged checkout with matching
archives and SHA256SUMS in dist, run `node stage.mjs rc --verify-only` or
`node stage.mjs stable --verify-only`. The command never uploads a package.
The publish job does not rebuild packages. Keep write access to this
repository restricted to trusted maintainers and review workflow changes.

**Check Reserve npm latest** runs daily at 06:41 UTC and on manual dispatch.
It compares the highest stable tag reachable from main with the public
`latest` versions of the workspaces in that tag. New RC-only packages join
the audit on their first stable tag. Run `npm run check:latest` locally after fetching the tags.
A tagged release awaiting publication will report a mismatch. The audit
never modifies npm tags. To resume an interrupted batch rerun the same
workflow on the tagged commit. The preflight skips only matching versions
with the correct integrity and channel. Investigate tag mismatches before
retrying. Never overwrite a newer distribution tag.

For 2.0, Booking Window ships under `@akariworks/reserve/extensions`.
Leave the standalone 1.x package and its registry tags unchanged.
Keep the private payment experiment outside the published workspaces.
Never publish development archives under the previous stable version.

## Start a new candidate cycle

Run `npm run changeset -- pre enter rc` once from a stable workspace to begin
a new RC cycle. Review the initial versions in `.changeset/pre.json`.
Use `npm run version:packages` for both prereleases and stable promotion.
The wrapper treats the optional Payload recurrence and waitlist peers as fixed internal
dependencies during version calculation to prevent a spurious major bump.
It restores both exact optional peers and starts RC numbering at 1.
Rehearse the version change in a disposable checkout first. Check that the
initial workspace versions match the previous stable release. After versioning,
run `node tags.mjs "reserve-v$(node -p "require('./engine/package.json').version")"`.

Before merging the first 2.0 candidate, [rehearse the move from 1.10.0](./integration.md#rehearsing-a-move-from-1100)
on a copy of the host data. Check delivery recovery and rollback with the
native or Payload procedure for each adapter in use.

For subsequent 2.0 candidates, run the [PostgreSQL and SDK checks](./README.md#check-a-postgresql-upgrade)
against a separate installation of the previous 2.0 build with the same host API.

RCs retain the stable install examples. Stable versioning updates the workspace
package README version labels and install pins. Review the repository README, guides,
changelog and site separately before announcing the release.

1. In RC mode run `npm run version:packages` for the
   next candidate, then `npm install --package-lock-only`. Review the lock,
   package versions, README examples, guides, API baseline and changelogs.
2. Run `npm ci`, `npm test`, `npm run pack:local` and
   `npm run stage:rc -- --dry-run`. Only archives whose manifest and checksum
   match the current workspace are eligible. Review the standalone CI tests,
   including the PostgreSQL job, and merge the release commit.
3. The successful prerelease job triggers **Publish Reserve** on main.
   Check the resulting npm versions, tags and hashes before updating the site.
   For a manual retry dispatch the exact RC version on main with channel
   `rc`. Disable dry run only after checking the failed run.
4. For a new package, first bootstrap it separately with
   `npm run stage:rc -- <full-package-name>` and approve it with 2FA.
   Configure its GitHub publisher using
   `npm trust github <package> --repo akariworks-dev/reserve --file release-standalone.yml --allow-publish --allow-stage-publish`.
   Confirm the relationship with `npm trust list <package>`.
   Existing stage-only publishers must be reviewed before replacement.

The RC channel accepts only versions ending in `-rc.N` and stages with `next`.

## Audit a published release

After a successful npm publish, a separate read-only job compares the public
GitHub ZIP and both checksum lists with the package names from the source tag.
It checks each tarball against npm metadata and the actual download, including
the current distribution tag (`latest` for stable, `next` for RC). Dry runs skip it.

If the audit fails, publication has already finished. Inspect the reported
package and assets before retrying. Run **Audit Reserve release** on main
with the exact version to repeat only the comparison. Manual checks ignore
moving distribution tags so older releases remain verifiable.

From a checkout with tags fetched, Node 24, curl and unzip, run
`node audit-release.mjs 1.4.0` or `node audit-release.mjs 1.4.0-rc.3`.
Append `--current` to require the corresponding distribution tag as well.

## Verify a stable npm release

After publication, check the public registry from the `packages/` directory.

```sh
node --input-type=module -e "import { names } from './release.mjs'; console.log(Object.values(names).join('\\n'))" |
while read -r package; do
  echo "$package"
  npm view "$package" dist-tags --registry=https://registry.npmjs.org/
done
```

All published `latest` tags should match the stable version. Check `next` separately.
If it points to an obsolete candidate, confirm that no new candidate is being
published before retiring that tag. Removing a tag leaves pinned installs intact.

Test the [installation commands](./integration.md#install-from-npm) in an empty
directory outside this workspace so local links cannot mask missing packages.
Check the published README for each package. Source edits reach npm through a
new package version. Never republish an existing version to refresh its README.

## Automatic GitHub prereleases

A push to main that changes the engine version to a new X.Y.Z-rc.N starts
the prerelease after the standalone and repository checks pass for that commit.
The workflow validates the workspace notes, attaches the tested ZIP and SHA256SUMS,
and creates an annotated reserve-v tag. It never moves an existing tag.
A rerun skips an already published release at the same commit. Check for an
unfinished draft before retrying an interrupted upload. GitHub does not start
a second tag workflow for tags created by the Actions token.

The separate dispatch job starts the npm workflow only after the prerelease
job succeeds. A feature branch push does not publish to npm.

## Calendar release checks

Run `npm run build` from the repository root, then run the offline suite.

```sh
node --test packages/contract/calendar*.test.js packages/contract/google.test.js packages/contract/microsoft.test.js
```

These tests use simulated responses. They exercise the real adapters, check
availability just before and after the occupied interval and attempt holds in
a disposable store. They do not prove that provider authorization works.

### Read-only checks on dedicated accounts

Use one timed busy event no longer than 24 hours, with at least five free
minutes on each side. Use exact UTC timestamps including milliseconds.
Supply the following values through a local secret manager or an ignored
`.env.local` at the repository root. Never commit tokens or paste them into
logs. Configure only the provider you are running. See [adapter permissions](calendar/README.md).

```dotenv
BUSY_START=2032-01-05T10:00:00.000Z
BUSY_END=2032-01-05T10:30:00.000Z
GOOGLE_CALENDAR_ID=primary
GOOGLE_ACCESS_TOKEN=
MICROSOFT_MAILBOX=room@example.test
MICROSOFT_ACCESS_TOKEN=
```

Use a delegated Microsoft work or school account. For Google, use the
calendar identifier returned by FreeBusy. Run the relevant command.

```sh
node packages/contract/calendar-live.js google --local
node packages/contract/calendar-live.js microsoft --local
```

Omit `--local` for environment variables. The file and environment are
never combined. Each command reads only the selected provider and checks
one exact busy interval with both margins free. It never writes events.
Record provider, commit, UTC date and result without calendar IDs or tokens.
Remove temporary credentials after the check.

### Export acceptance

On isolated calendars with write permission, separately confirm, reschedule
and cancel a test booking. Verify one private non-blocking copy, no duplicate
after retry, updated timing after the move and removal after cancellation.
Record these outcomes separately from the read-only checks.
