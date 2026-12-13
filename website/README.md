## Shared AKARI documentation

The AKARI site builds this product from a pinned Git commit. Edit the existing
guide sources, examples and release data alongside the library. Configure the
header links and demo entry in `src/data/akari.json`. Paths start at the manual
root. Keep the documented version in `src/data/release.ts` aligned with the
published package and include the matching archives and checksums.

The shared site owns layout, styles, search and interactive controls. The local
Astro application remains a compatibility preview during migration. Its Worker
must not reclaim the production routes. Keep existing Vercel redirects intact.

# Reservation Engine website

The landing page and documentation use Astro and Starlight. This private project shares the typography, layout, and layered mark of [Regpick](https://github.com/akariworks-dev/regpick/tree/main/website). Reserve is element 03 (Re) of the AKARI family. Its calendar and controls use ultramarine (#2345CE). The package and documentation retain the Reservation Engine name.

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

Each example has a stable link. Use `/#demo` for holds, `/#capacity` for a workshop, `/#buffers` for cleanup, `/#resources` for a room and coach, `/#notice` for the minimum notice policy and `/#zones` for the repeated hour in Warsaw. The scenarios in `src/components/Scenarios.astro` run against fixed sample data. Capacity and booking windows use the domain modules. The time zone example uses the browser’s Intl formatter.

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

## Cloudflare Workers Builds

Connect main with root directory `website` and Node 24. Set `SKIP_DEPENDENCY_INSTALL=1` to avoid selecting pnpm from the parent repository. Build with
`npm ci && npm run check && npm run build:worker` and deploy with
`npx wrangler@4.173.1 deploy`. The Worker serves only /reserve/docs
and its descendants. The product page is maintained separately.
Use the regular build for local root-based previews.
