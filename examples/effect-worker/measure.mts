import { build } from 'esbuild'
import { gzipSync } from 'node:zlib'

import { deliverWithPromise } from '../../src/integrations/delivery.js'
import { deliverWithEffect } from './runner.mjs'

const noop = { run: async () => {}, timeoutMs: 10000 }
for (const [entry, runner] of [
  ['../../src/integrations/delivery.ts', deliverWithPromise],
  ['runner.mts', deliverWithEffect],
] as const) {
  const result = await build({
    bundle: true,
    entryPoints: [entry],
    format: 'esm',
    minify: true,
    platform: 'node',
    target: 'node22',
    write: false,
  })
  const { contents } = result.outputFiles[0]
  for (let i = 0; i < 500; i++) await runner(noop)
  const samples = []
  for (let n = 0; n < 5; n++) {
    const start = performance.now()
    for (let i = 0; i < 2000; i++) await runner(noop)
    samples.push(((performance.now() - start) * 1000) / 2000)
  }
  console.log({
    entry,
    bytes: contents.byteLength,
    gzip: gzipSync(contents).length,
    medianUs: samples.sort((a, b) => a - b)[2],
  })
}
