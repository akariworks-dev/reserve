import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";
import { syncDocs, sidebar } from "./scripts/sync-docs.mjs";

await syncDocs();

export default defineConfig({
  site: process.env.SITE_URL,
  redirects: {
    "/roadmap": "/getting-started/#before-going-live",
    "/development":
      "https://github.com/wojtowicz-artur/reservation-engine/blob/main/docs/development.md",
    "/releases":
      "https://github.com/wojtowicz-artur/reservation-engine/blob/main/docs/releases.md",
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
          href: "https://github.com/wojtowicz-artur/reservation-engine",
        },
      ],
      sidebar,
    }),
  ],
});
