# Reserve release candidates

Run these commands in packages/ with Node 24.22.3 or later on the 24.x line
and npm 12.2.3. The root project, its v* tags and root .changeset directory
belong to the separate Payload 3 plugin.

1. Add a change with `npm run changeset`. The workspace fixes all eight
   versions together. In RC mode run `npm run version:packages` for the
   next candidate, then `npm install --package-lock-only`. Review the lock,
   package versions, README examples, guides, API baseline and changelogs.
2. Run `npm ci`, `npm test`, `npm run pack:local` and
   `npm run stage:rc -- --dry-run`. Only archives whose manifest and checksum
   match the current workspace are eligible. Review the standalone CI tests,
   including the PostgreSQL job, and merge the release commit.
3. For the first release, an npm maintainer stages the tested archives with
   `npm run stage:rc`. For later releases dispatch Stage Reserve RC on main
   with the exact RC version once npm trusted publishing is configured.
   The workflow stages the tested GitHub artifact, without rebuilding or using
   a registry token. Never stage the same version twice. If interrupted, use
   `npm stage list` and pass only missing full package names after
   `npm run stage:rc --`.
4. Check the version, tag, access and hashes on all eight packages.
   Approve the batch in npm account settings using 2FA, or use
   `npm stage approve <stage-id>` in dependency order, contracts first.
   Check the next tag for every package before changing the site.
5. For each package, configure npm trusted publishing using
   `npm trust github <package> --repo akariworks-dev/reserve --file release-standalone.yml --allow-stage-publish`.
   Confirm the relationship with `npm trust list <package>`.
   Configure this near the next release so it can be validated promptly.

The RC workflow only stages versions ending in -rc.N with the next tag.
Stable publication is a separate release decision.
