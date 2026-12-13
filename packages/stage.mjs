import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { archiveName, names } from './release.mjs'

const read = file => JSON.parse(readFileSync(file, 'utf8'))
const { version } = read('engine/package.json')
if (!/^\d+\.\d+\.\d+-rc\.\d+$/.test(version)) throw Error('Expected an RC version')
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
  return { name, archive }
})
// Validate the full set before uploading anything. A retry can select a subset.
const selection = process.argv.slice(2).filter(arg => arg !== '--dry-run')
for (const name of selection) if (!Object.values(names).includes(name)) throw Error('Unknown package ' + name)
for (const { name, archive } of artifacts) {
  if (selection.length && !selection.includes(name)) continue
  execFileSync('npm', ['stage','publish','./'+archive,'--registry=https://registry.npmjs.org/',
    '--access','public','--tag','next', ...(process.argv.includes('--dry-run') ? ['--dry-run'] : [])],
    {stdio:'inherit'})
}
