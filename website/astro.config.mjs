import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";
import { syncDocs, sidebar } from "./scripts/sync-docs.mjs";

await syncDocs();

export default defineConfig({
  site: process.env.AKARI_DOCS ? "https://akariworks.dev" : process.env.SITE_URL,
  base: process.env.AKARI_DOCS ? "/reserve/docs/" : "/",
  redirects: {
    "/roadmap": process.env.AKARI_DOCS ? "/reserve/docs/getting-started/#before-going-live" : "/getting-started/#before-going-live",
    "/development":
      "https://github.com/akariworks-dev/reserve/blob/main/docs/development.md",
    "/releases":
      "https://github.com/akariworks-dev/reserve/blob/main/docs/releases.md",
  },
  devToolbar: { enabled: false },
  integrations: [
    starlight({
      title: "Reservation Engine",
      components: {
        Hero: "./src/components/Hero.astro",
        Header: "./src/components/Header.astro",
        Head: "./src/components/Head.astro",
      },
      customCss: ["./src/styles/custom.css"],
      social: [
        {
          icon: "github",
          label: "GitHub",
          href: "https://github.com/akariworks-dev/reserve",
        },
      ],
      sidebar,
    }),
  ],
});
