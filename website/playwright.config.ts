import { defineConfig } from "@playwright/test";

const baseURL = "http://127.0.0.1:4391";

export default defineConfig({
  testDir: "./tests",
  testMatch: "**/*.pw.ts",
  forbidOnly: !!process.env.CI,
  use: {
    baseURL,
    launchOptions: { executablePath: process.env.CHROMIUM_PATH },
  },
  webServer: {
    command: "npm run preview -- --host 127.0.0.1 --port 4391 --ignore-lock",
    url: baseURL,
  },
});
