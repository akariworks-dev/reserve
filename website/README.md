# Reservation Engine website

The landing page and documentation use Astro and Starlight. This private project shares the typography, layout, and layered mark of [Regpick](https://github.com/wojtowicz-artur/regpick/tree/main/website). Its blue calendar, booking examples, and documentation belong to Reservation Engine.

Run these commands from `website/` with Node 24 and npm. The site reads the engine's package metadata, documentation and pure domain modules from the parent checkout. No Payload server or database is needed.

```sh
npm ci
npm run dev
```

Edit guides in [the repository docs](../docs/). On startup the site converts top-level Markdown guides to Starlight pages, adjusts internal links and removes GitHub navigation. Restart the dev server to pick up guide changes.

## Check the static site

```sh
npm run check
npm run build
npx playwright install chromium
npm test
npm run preview
```

Set `CHROMIUM_PATH` to use an existing local Chromium installation. The build checks page links and anchors. Playwright exercises the static output, including search, theme selection, navigation, copy and booking controls.

The booking demo runs entirely in the browser. The engine generates candidate times and checks capacity against a sample studio schedule in UTC. The 30-second hold and confirmed slots live in memory until reset or reload. The demo sends no booking requests.

## Hosting

Serve `website/dist/` at the root of a static origin. Set `SITE_URL` to the public origin at build time for canonical URLs and a sitemap. Configure the build to include files above the website directory. The website has a separate lockfile and is excluded from the engine's published package.
