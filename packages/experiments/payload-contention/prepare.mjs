// Stage only the fixture, benchmark code and compiled adapter. The test
// machine needs Docker and Linux shell tools, not a checkout or npm login.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

assert.equal(
  process.argv.length,
  3,
  'Usage: node experiments/payload-contention/prepare.mjs NEW_DIRECTORY',
)
const source = fileURLToPath(new URL('.', import.meta.url))
const root = resolve(source, '../..')
const output = resolve(process.argv[2])
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
const commit = git('rev-parse', 'HEAD')
const changes = git('status', '--porcelain', '--', 'payload/src', 'payload/package.json')
if (changes)
  console.warn('Local adapter changes present. COMMIT identifies the base. Compare SHA256SUMS.')
await mkdir(output)
await mkdir(join(output, 'bin'))
await writeFile(join(output, 'COMMIT'), commit + (changes ? '+local' : '') + '\n')
const copy = (path, name) => copyFile(path, join(output, name))
for (const name of [
  'package.json',
  'package-lock.json',
  'pilot.sh',
  'README.md',
  'bin/plan.mjs',
  'bin/race.mjs',
  'bin/measure.mjs',
  'bin/run.mjs',
  'bin/workload.mjs',
  'bin/locks.mjs',
  'bin/stats.mjs',
  'bin/report.mjs',
]) {
  await copy(join(source, name), name)
}
for (const name of [
  'fixtures.ts',
  'pg-benchmark.mjs',
  'postgres-lock.ts',
  'waitlist-diagnostics.ts',
]) {
  await copy(join(root, 'contract', name), 'bin/' + name)
}
await copy(join(root, 'examples/waitlist/dispatch.ts'), 'bin/dispatch.ts')
await copy(join(root, '../LICENSE'), 'LICENSE')
execFileSync(
  process.execPath,
  [
    join(root, 'node_modules/typescript/bin/tsc'),
    '-p',
    'payload',
    '--outDir',
    join(output, 'updated'),
    '--declaration',
    'false',
  ],
  { cwd: root, stdio: 'inherit' },
)
await copy(join(root, 'payload/package.json'), 'updated/package.json')

const sums = []
for (const file of await readdir(output, { recursive: true, withFileTypes: true })) {
  if (!file.isFile()) continue
  const path = join(file.parentPath, file.name)
  const hash = createHash('sha256')
    .update(await readFile(path))
    .digest('hex')
  sums.push(hash + '  ' + path.slice(output.length + 1))
}
await writeFile(join(output, 'SHA256SUMS'), sums.sort().join('\n') + '\n')
console.log('Bundle prepared in', output)
