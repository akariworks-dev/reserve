import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { archiveName } from './release.mjs'
import { taggedNames } from './registry.mjs'
import { verifyPublication } from './verify-publication.mjs'

export function archives(zip, sums, names, version) {
  // Read only expected entries to stdout. Never unpack paths from the ZIP.
  const unzip = (...args) => execFileSync('unzip', args, { maxBuffer: 16 * 1024 * 1024 })
  const entries = unzip('-Z1', zip).toString().replace(/\n$/, '').split('\n')
  const files = names.map(name => archiveName({ name, version }))
  const expected = new Set([...files, 'SHA256SUMS'])
  for (const entry of entries) {
    if (!expected.delete(entry)) throw Error('Unexpected or duplicate entry ' + entry)
  }
  if (expected.size) throw Error('Missing entries: ' + [...expected].join(', '))
  if (!sums.equals(unzip('-p', zip, 'SHA256SUMS'))) throw Error('SHA256SUMS files differ')
  const lines = sums.toString().replace(/\n$/, '').split('\n')
  if (lines.length !== names.length) throw Error('Unexpected checksum count')
  return names.map((name, i) => {
    const data = unzip('-p', zip, files[i])
    const sha = createHash('sha256').update(data).digest('hex')
    if (!lines.includes(sha + '  ' + files[i])) throw Error('Checksum mismatch for ' + name)
    return { name, integrity: 'sha512-' + createHash('sha512').update(data).digest('base64') }
  })
}

if (import.meta.main) {
  const [version, option] = process.argv.slice(2)
  if (!version || (option && option !== '--current')) throw Error('Expected VERSION [--current]')
  const names = taggedNames(version)
  const tag = 'reserve-v' + version
  const dir = mkdtempSync(join(tmpdir(), 'reserve-audit-'))
  try {
    const download = file => {
      const url = 'https://github.com/akariworks-dev/reserve/releases/download/' + tag + '/' + file
      const path = join(dir, file)
      execFileSync('curl', ['-fsSL', '--proto', '=https', '--retry', '3', '--max-time', '60', '-o', path, url])
      return path
    }
    const artifacts = archives(download(tag + '.zip'), readFileSync(download('SHA256SUMS')), names, version)
    const mode = version.includes('-rc.') ? 'rc' : 'stable'
    await verifyPublication(artifacts, version, mode, { checkTag: option === '--current' })
    console.log(tag + ': ' + names.length + ' archives match GitHub SHA256SUMS and npm SHA-512.')
    for (const name of names) console.log('- ' + name + '@' + version)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
