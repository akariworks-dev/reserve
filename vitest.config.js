import path from 'path'
import { loadEnv } from 'payload/node'
import { fileURLToPath } from 'url'
import tsconfigPaths from 'vite-tsconfig-paths'
import { defineConfig } from 'vitest/config'

const dirname = path.dirname(fileURLToPath(import.meta.url))

export default defineConfig(() => {
  loadEnv(path.resolve(dirname, './dev'))
  return {
    plugins: [tsconfigPaths({ ignoreConfigErrors: true })],
    test: {
      environment: 'node',
      // The independent Node contract suite installs Payload 4 in packages/.
      exclude: ['packages/**', 'dev/e2e.spec.ts', '**/node_modules/**', '**/.claude/**', '**/.worktrees/**'],
      // A shared replica set and overlapping fixtures require serial execution.
      fileParallelism: false,
      globalSetup: ['./dev/globalSetup.ts'],
      hookTimeout: 30_000,
      name: 'integration',
      testTimeout: 30_000,
    },
  }
})
