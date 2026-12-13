# Reservation Engine website

The Astro and Starlight site has two documentation paths. The homepage demo and downloadable archive use the Payload 3 plugin. The standalone guides cover the private engine packages, native PostgreSQL and Payload 4.

Run these commands from `website/` with Node 24 and npm. The site reads the engine's package metadata, documentation and pure domain modules from the parent checkout. No Payload server or database is needed.

```sh
npm ci
npm run dev
```

## Edit the source guides

| Site page | Source |
| --- | --- |
| [Guide index](../docs/README.md) at `/guides/` | `docs/README.md` |
| Standalone overview | [packages/README.md](../packages/README.md) |
| Setup, checkout, delivery, monitoring and upgrades | [packages/integration.md](../packages/integration.md) |
| Payload 3 guides | Selected Markdown files in [docs](../docs/) |
| Landing page and plugin changelog | [Authored MDX](./src/content/docs/) and [components](./src/components/) |

Edit the [navigation and chapter list](./scripts/sync-docs.mjs) when adding a guide or renaming a chapter heading. Keep relative Markdown links usable on GitHub. Restart the dev server to regenerate the site pages. Files ending in `.md` in `src/content/docs/` are generated and ignored by Git. Contributor instructions, release procedures and historical measurements stay in the repository.

## Check the static site

```sh
npm run check
npm run build
npx playwright install chromium
npm test
npm run preview
```

Set `CHROMIUM_PATH` to use an existing local Chromium installation. The build checks page links and anchors. Playwright exercises the static output, including search, theme selection, navigation, copy and booking controls.

## Booking demo

The booking demo runs entirely in the browser. The engine generates candidate times and checks capacity against a sample meeting room schedule in UTC. The 30-second hold and confirmed slots live in memory until reset or reload. A second capacity check simulates someone else trying the same time. The conflict message and SDK snippet illustrate what a real server would do. The demo sends no booking requests.

## Release downloads

The commands on the homepage install a versioned archive from `/releases/`. The download contains the Payload 3 plugin. It is separate from the private Payload 4 workspace and requires no npm publication. The build verifies the archive name, package version and SHA-256.

To prepare a new candidate, run these commands from the repository root with the engine dependencies installed. Keep existing downloads unchanged.

```sh
pnpm build
version=$(node -p "require('./package.json').version")
archive="reservation-engine-$version.tgz"
test ! -e "website/public/releases/$archive" && \
  bash scripts/check-package.sh "website/public/releases/$archive" && \
  (cd website/public/releases && sha256sum "$archive" > "$archive.sha256")
```

Update `website/src/data/release.ts`, the [getting started guide](../docs/getting-started.md) and the [changelog](src/content/docs/changelog.mdx) together. Run the website checks above.

## Hosting

Serve `website/dist/` at the root of a static origin. Set `SITE_URL` to the public origin at build time for canonical URLs, the install command and a sitemap. Without it, install commands use the current origin. Configure the build to include files above the website directory. The website has a separate lockfile and is excluded from the engine's published package.
