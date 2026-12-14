import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { channel, pending, verifySource } from './registry.mjs'
import { archiveName, names } from './release.mjs'

const read = file => JSON.parse(readFileSync(file, 'utf8'))
const { version } = read('engine/package.json')
const mode = process.argv[2]
const tag = channel(version, mode)
const dryRun = process.argv.includes('--dry-run')
if (!dryRun) verifySource(version, mode)
const checksums = readFileSync('dist/SHA256SUMS', 'utf8').trim().split('\n')
const artifacts = Object.entries(names).map(([dir, name]) => {
  const pkg = read(dir + '/package.json')
  const file = archiveName(pkg)
  const archive = 'dist/' + file
  const hash = createHash('sha256').update(readFileSync(archive)).digest('hex')
  if (!checksums.includes(hash + '  ' + file)) throw Error('Checksum mismatch for ' + file)
  const packed = JSON.parse(execFileSync('tar', ['-xOzf',archive,'package/package.json']))
  if (packed.name !== name || packed.version !== version || packed.private ||
      JSON.stringify(packed) !== JSON.stringify(pkg)) throw Error('Unexpected manifest for ' + name)
  const integrity = 'sha512-' + createHash('sha512').update(readFileSync(archive)).digest('base64')
  return { name, archive, integrity }
})
// Validate the full set before uploading anything. A retry can select a subset.
const selection = process.argv.slice(3).filter(arg => arg !== '--dry-run')
for (const name of selection) if (!Object.values(names).includes(name)) throw Error('Unknown package ' + name)
const selected = artifacts.filter(({ name }) => !selection.length || selection.includes(name))
const uploads = await pending(selected, version, mode, fetch, dryRun || selection.length === 1)
console.log(version, tag, uploads.length, 'to stage,', selected.length - uploads.length, 'already verified on npm')
for (const { archive } of uploads) {
  execFileSync('npm', ['stage','publish','./'+archive,'--registry=https://registry.npmjs.org/',
    '--access','public','--tag',tag, ...(dryRun ? ['--dry-run'] : [])],
    {stdio:'inherit'})
}
