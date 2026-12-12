import { defineConfig } from '@playwright/test'

// Use a private, disposable database and server. Never book into an existing dev app.
export default defineConfig({
  testDir: './dev',
  testMatch: '**/e2e.spec.ts',
  forbidOnly: Boolean(process.env.CI),
  timeout: 90000,
  use: { baseURL: 'http://127.0.0.1:3107' },
  webServer: {
    command: 'pnpm dev --hostname 127.0.0.1 --port 3107',
    env: {
      DATABASE_URL: '',
      MT: '',
      NEXT_TELEMETRY_DISABLED: '1',
      PG_URL: '',
      SQLITE: '1',
      SQLITE_URL: 'file::memory:?cache=shared',
    },
    url: 'http://127.0.0.1:3107/api/services?limit=1',
    timeout: 120000,
  },
})
