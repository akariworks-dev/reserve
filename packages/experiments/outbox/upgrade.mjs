// Exercise the same process-interruption fixture across the runtime boundary.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const legacy = process.env.RESERVE_NODE24
assert(legacy, 'Set RESERVE_NODE24 to a Node 24 executable')
const url = new URL(process.env.RESERVE_TEST_PG)
assert.equal(url.protocol, 'postgres:')
assert.equal(url.hostname, '127.0.0.1')
assert.equal(url.pathname, '/reserve_contract')
assert.equal(url.search, '')
function run(cmd, args, expected = 0, input) {
  const result = spawnSync(cmd, args, { cwd: root, input, timeout: 60000, maxBuffer: 8 * 1024 ** 2 })
  if (result.error) throw result.error
  assert.equal(result.status, expected, [cmd, ...args, result.stderr, result.status === expected ? '' : result.stdout, result.signal].join(' '))
  return result.stdout
}
const version = run(legacy, ['-v']).toString().trim()
assert.match(version, /^v24\./)
console.log('1.10.0', version, 'candidate', process.version)
// Inherit pg and TypeScript from the workspace. Override all three Reserve packages locally.
const old = mkdtempSync(join(root, '.upgrade-'))
try {
  const packages = { contracts: 'reserve-contracts', engine: 'reserve', postgres: 'reserve-postgres' }
  const archive = run('git', ['archive', 'reserve-v1.10.0', ...Object.keys(packages),
    'contract/fixtures.js', 'contract/postgres-interruption.ts', 'package.json'])
  run('tar', ['-xf', '-', '-C', old], 0, archive)
  const modules = join(old, 'node_modules', '@akariworks')
  mkdirSync(modules, { recursive: true })
  for (const [dir, name] of Object.entries(packages)) {
    symlinkSync(join(old, dir), join(modules, name), 'dir')
    run(legacy, ['node_modules/typescript/bin/tsc', '-p', join(old, dir)])
  }
  const baseline = [legacy, join(old, 'contract/postgres-interruption.ts')]
  const candidate = [process.execPath, join(root, 'contract/postgres-interruption.ts')]
  for (const [label, writer, reader] of [
    ['upgrade', baseline, candidate],
    ['rollback', candidate, baseline],
  ]) {
    const scope = randomUUID()
    run(writer[0], [writer[1], 'write', scope], 81)
    const key = run(writer[0], [writer[1], 'deliver', scope], 82).toString().trim()
    assert.ok(key)
    console.log(label, run(reader[0], [reader[1], 'recover', scope, key]).toString().trim())
  }
} finally {
  rmSync(old, { recursive: true, force: true })
}
