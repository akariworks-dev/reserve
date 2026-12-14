import { verifyPublication } from './verify-publication.mjs'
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
const direct = process.argv.includes('--direct')
const verifyOnly = process.argv.includes('--verify-only')
if (verifyOnly && (direct || dryRun)) throw Error('Use --verify-only by itself')
if (!dryRun && !verifyOnly) verifySource(version, mode)
if (direct && !dryRun) {
  const { GITHUB_REF, GITHUB_REPOSITORY, GITHUB_WORKFLOW_REF } = process.env
  if (GITHUB_REF !== 'refs/heads/main' || GITHUB_REPOSITORY !== 'akariworks-dev/reserve' ||
      GITHUB_WORKFLOW_REF !== 'akariworks-dev/reserve/.github/workflows/release-standalone.yml@refs/heads/main')
    throw Error('Direct publishing requires the trusted workflow on main')
  const commit = execFileSync('git', ['rev-parse', 'refs/tags/reserve-v' + version + '^{commit}'], { encoding: 'utf8' })
  if (commit.trim() !== process.env.GITHUB_SHA) throw Error('Release tag does not match workflow commit')
}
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
const selection = process.argv.slice(3).filter(arg => arg !== '--dry-run' && arg !== '--direct' && arg !== '--verify-only')
for (const name of selection) if (!Object.values(names).includes(name)) throw Error('Unknown package ' + name)
const selected = artifacts.filter(({ name }) => !selection.length || selection.includes(name))
if (!verifyOnly) {
  const uploads = await pending(selected, version, mode, fetch, !direct && (dryRun || selection.length === 1))
  console.log(version, tag, uploads.length, direct ? 'to publish,' : 'to stage,', selected.length - uploads.length, 'already verified on npm')
  const command = direct ? ['publish', '--ignore-scripts'] : ['stage', 'publish']
  if (direct && !dryRun) command.push('--provenance')
  for (const { archive } of uploads) {
    execFileSync('npm', [
      ...command, './' + archive, '--registry=https://registry.npmjs.org/',
      '--access', 'public', '--tag', tag, ...(dryRun ? ['--dry-run'] : []),
    ], { stdio: 'inherit' })
  }
}

if (verifyOnly || (direct && !dryRun)) {
  await verifyPublication(selected, version, mode)
  console.log('Verified downloaded archives and', tag, 'for', selected.length, 'packages')
}
