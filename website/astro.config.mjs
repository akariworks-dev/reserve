import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";
import { syncDocs } from "./scripts/sync-docs.mjs";

await syncDocs();

export default defineConfig({
  site: process.env.SITE_URL,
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
        { icon: "github", label: "GitHub", href: "https://github.com/wojtowicz-artur/reservation-engine" },
      ],
      sidebar: [
        { label: "Standalone engine", items: ["engine", "integration"] },
        { label: "Payload 3 plugin", items: ["getting-started", "adapters", "examples"] },
        {
          label: "Booking flows",
          items: ["booking-features", "slot-holds", "booking-commands", "policies", "status-machine", "staff-scheduling"],
        },
        {
          label: "Reference",
          items: ["configuration", "rest-api", "hooks-api", "collections", "access-control", "advanced"],
        },
        {
          label: "Integrations",
          items: ["external-busy", "multi-tenancy", "timezones", "i18n"],
        },
        { label: "Operations", items: ["concurrency", "reliability"] },
        { label: "Project", items: ["changelog", "roadmap", "development", "releases"] },
      ],
    }),
  ],
});
