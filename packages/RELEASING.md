# Standalone Reserve releases

Run these commands in `packages/` with Node 24.22.3 or later on the 24.x line
and npm 12.2.3. The root project, its legacy-v* tags and root .changeset directory
belong to the separate Payload 3 plugin.

The nine workspaces share a version. Record changes with `npm run changeset`.
Use the following procedure to promote the reviewed RC to a stable source
release. npm publication, Git tags and deployment are separate actions.

## Source tags and release notes

Use annotated `reserve-vX.Y.Z` or `reserve-vX.Y.Z-rc.N` tags for the standalone
engine. The original source milestones are 1.0.0 (c23c454), 1.1.0 (03400e3)
and 1.2.0 (71ecebf). These tags preserve the package names at each milestone.
Keep historical `v*`, `relax-v*` and `reserve-0.2.2` references unchanged.
Only `legacy-v*` triggers the [Payload 3 publication workflow](../docs/releases.md)
on commits with the new workflow. Older commits retain their original workflows.

From a full checkout of main with tags fetched, run:

```sh
git fetch origin --tags
node tags.mjs --latest
node tags.mjs "reserve-v$(node -p "require('./engine/package.json').version")"
```

The first Node command selects the highest stable engine version reachable
from HEAD. The second checks all nine current manifests and prints only their
matching Changesets entries. Run the latter on the release checkout before
tagging. Future engine tag pushes run read-only verification and put these notes
in the Actions summary. For a GitHub Release, use the reviewed notes and
mark RCs as prereleases. Reserve Latest for a stable engine release.
Unfiltered git describe and GitHub's Tags view still include historical tags.

## Promote the last RC

1. Preserve all nine tested candidate archives and their `SHA256SUMS` in a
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
   Leave the root plugin and its changesets alone.
3. Build from a clean install. For the 1.2.0 promotion, provide the directory
   containing the verified 1.2.0-rc.4 tarballs as the first argument below.

   ```sh
   npm ci
   npm test
   npm run pack:local
   (cd dist && sha256sum --check SHA256SUMS)
   node contract/compare-rc.js /path/to/rc4 1.2.0-rc.4
   ```

   The [archive check](./contract/compare-rc.js) compares the file lists,
   manifests, runtime, declarations and licenses of both sets. Only the
   README files and release versions in the manifests may differ. Investigate
   any mismatch before promotion. `npm test` also checks the reviewed
   [public API](./contract/public-api.txt) and HTTP contract.
4. Run the [PostgreSQL upgrade and SDK checks](./README.md#check-a-postgresql-upgrade)
   against the candidate installation. Verify the standalone CI and site checks
   on the release commit. Distribute only files listed in the new checksum file
   since a local `dist/` may still contain previous versions.

The RC staging command rejects a stable version before opening any archive.
For a stable release, merge the tested commit to main and push an annotated
`reserve-vX.Y.Z` tag on that exact commit. Before main advances, dispatch
**Stage Reserve** on main with the exact version, channel `stable` and the
default dry run. Verify its tests and archive summary, then dispatch the same
inputs with dry run disabled. Only this second job can use OIDC. It stages
the tested archives with `latest` and requires npm approval as described below.
The workflow rejects untagged stable commits, mismatched versions and older
tags. For a local archive comparison use `npm run stage:stable -- --dry-run`.
This local command checks the archives against npm without checking HEAD.

**Check Reserve npm latest** runs daily at 06:41 UTC and on manual dispatch.
It compares the highest stable tag reachable from main with the public
`latest` versions of the workspaces in that tag. New RC-only packages join
the audit on their first stable tag. Run `npm run check:latest` locally after fetching the tags.
A newly tagged release pending approval will report a mismatch until approved.
The check never modifies npm tags. Investigate failed packages individually.
The staging preflight skips already published archives only if the integrity
and distribution tag match. To resume an interrupted batch, check
`npm stage list` and pass only missing package names to
`npm run stage:stable --` on the release checkout.

## Start a new candidate cycle

Run `npm run changeset -- pre enter rc` once from a stable workspace to begin
a new RC cycle. Review the initial versions in `.changeset/pre.json`.

1. In RC mode run `npm run version:packages` for the
   next candidate, then `npm install --package-lock-only`. Review the lock,
   package versions, README examples, guides, API baseline and changelogs.
2. Run `npm ci`, `npm test`, `npm run pack:local` and
   `npm run stage:rc -- --dry-run`. Only archives whose manifest and checksum
   match the current workspace are eligible. Review the standalone CI tests,
   including the PostgreSQL job, and merge the release commit.
3. For the first release, an npm maintainer stages the tested archives with
   `npm run stage:rc`. For later releases dispatch **Stage Reserve** on main
   with the exact RC version and channel `rc`. Check the dry run first, then
   disable dry run to submit the batch for approval.
   The workflow stages the tested GitHub artifact, without rebuilding or using
   a registry token. Never stage the same version twice. If interrupted, use
   `npm stage list` and pass only missing full package names after
   `npm run stage:rc --`.
4. Check the version, tag, access and hashes on all nine packages.
   Approve the batch in npm account settings using 2FA, or use
   `npm stage approve <stage-id>` in dependency order, contracts first.
   Check the next tag for every package before changing the site.
5. For a new package, first stage its initial RC from an authorized npm account
   with `npm run stage:rc -- <full-package-name>` and approve it with 2FA. Configure trust before using OIDC for that package.
   For each package, configure npm trusted publishing using
   `npm trust github <package> --repo akariworks-dev/reserve --file release-standalone.yml --allow-stage-publish`.
   Confirm the relationship with `npm trust list <package>`.
   Configure this near the next release so it can be validated promptly.

The RC channel accepts only versions ending in `-rc.N` and stages with `next`.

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

Stable releases and npm approvals remain separate. Before staging to next,
check npm stage list and configure trusted publishing for every new package.

## Live calendar import check

After building in packages/, use a dedicated test calendar for each provider.
Create one timed busy event lasting at most a day with five free minutes
before and after it. Set BUSY_START and BUSY_END to its UTC boundaries
(e.g. 2026-12-15T10:00:00.000Z and 2026-12-15T10:30:00.000Z).
Supply short-lived tokens through a local secret manager. Keep them out of
command arguments, logs and source control. See [adapter permissions](calendar/README.md).

- Set GOOGLE_CALENDAR_ID and GOOGLE_ACCESS_TOKEN and run `node contract/calendar-live.js google`.
- Set MICROSOFT_MAILBOX and MICROSOFT_ACCESS_TOKEN for a delegated work or
  school account and run `node contract/calendar-live.js microsoft`.

Each command only reads availability. It checks the exact imported interval
and both free margins. Record provider, commit, date and outcome. Separately
verify export on isolated calendars by confirming, moving and cancelling a
test booking. Check for one private non-blocking copy, no duplicate after a
retry, the updated time after the move and no remaining copy after cancellation.
