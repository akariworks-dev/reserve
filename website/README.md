# Reserve documentation

TypeScript 7.1.2 checks the site after Astro sync. The private `tools/astro-check` workspace supplies the TypeScript 5 compiler API required by the Astro language server. Run `npm run check` here to execute both checks.

Run `npm ci`, `npm run check`, `npm run build` and `npm test` in this directory with Node 24.22.3 and Chromium. Set CHROMIUM_PATH to use a local browser. Run `npm run dev` for the local Astro preview.

The shared AKARI site owns the production layout, search and routes. Its Reserve pin selects this manual and the demo modules. Keep the stable installation in `src/data/release.ts` aligned with npm latest. The engine manifest identifies the source preview. Update the shared pin after reviewing both builds.

## Source guides

Edit `../docs/*.md`, `../packages/README.md`, `../packages/integration.md` and `../packages/calendar/README.md`. The sidebar and redirects live in `scripts/sync-docs.mjs`. Generated Markdown under `src/content/docs` is disposable. Edit the landing metadata and changelog in MDX. Keep archived downloads and SHA-256 files available for existing links.

## Booking demo

The browser uses the Reserve domain modules for slot generation, capacity and booking windows. The clock, holds and confirmations are simulated locally. Keep the six example IDs stable. The interactive clinic in packages/examples exercises server checkout.
