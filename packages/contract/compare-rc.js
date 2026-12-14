// Run from packages/ with the trusted, checksummed archives of the final RC.
// Compare shipped files directly. The workspace may still contain older tarballs.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { archiveName, names } from '../release.mjs'

const [directory, candidate] = process.argv.slice(2)
assert(directory && candidate, 'Usage: node contract/compare-rc.js <archive-directory> <rc-version>')
const manifest = dir => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
const { version } = manifest('engine')
assert.match(version, /^\d+\.\d+\.\d+$/)
assert.match(candidate, /^\d+\.\d+\.\d+-rc\.\d+$/)
assert.equal(candidate.split('-')[0], version)
const packages = Object.values(names)

function open(dir, name, version) {
  const file = archiveName({ name, version })
  const archive = join(dir, file)
  const hash = createHash('sha256').update(readFileSync(archive)).digest('hex')
  const sums = readFileSync(join(dir, 'SHA256SUMS'), 'utf8').trim().split(/\r?\n/)
  assert(sums.includes(hash + '  ' + file), 'Checksum mismatch for ' + file)
  const files = execFileSync('tar', ['-tzf', archive], { encoding: 'utf8' }).trim().split('\n').sort()
  const read = path => execFileSync('tar', ['-xOzf', archive, path])
  const pkg = JSON.parse(read('package/package.json'))
  assert.equal(pkg.name, name)
  assert.equal(pkg.version, version)
  return { files, read, pkg }
}

let runtime = 0
let declarations = 0
for (const [dir, name] of Object.entries(names)) {
  const rc = open(directory, name, candidate)
  const stable = open('dist', name, version)
  assert.deepEqual(stable.files, rc.files, name + ' file list changed')
  assert.deepEqual(stable.pkg, manifest(dir), name + ' manifest differs from workspace')
  rc.pkg.version = version
  for (const dep of Object.keys(rc.pkg.dependencies ?? {})) {
    if (!packages.includes(dep)) continue
    assert.equal(rc.pkg.dependencies[dep], candidate)
    rc.pkg.dependencies[dep] = version
  }
  assert.deepEqual(stable.pkg, rc.pkg, name + ' changed beyond release versions')
  for (const path of rc.files) {
    if (path === 'package/package.json' || path === 'package/README.md') continue
    assert(stable.read(path).equals(rc.read(path)), name + ' changed ' + path)
    if (path.endsWith('.js')) runtime++
    if (path.endsWith('.d.ts')) declarations++
  }
  console.log(name, candidate, '→', version, 'verified')
}
console.log(runtime, 'JavaScript files and', declarations, 'declarations matched byte for byte')
