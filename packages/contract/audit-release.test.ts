import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { archives } from '../audit-release.mjs'
import { taggedNames } from '../registry.mjs'

test('RC audit requires the exact tagged set and both checksum files', t => {
  const version = '1.4.0-rc.3'
  const names = taggedNames(version, (path: string) => path === 'package.json'
    ? { workspaces: ['engine'] } : { name: '@akariworks/reserve', version })
  const dir = mkdtempSync(join(tmpdir(), 'audit-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = 'akariworks-reserve-' + version + '.tgz'
  const sha = createHash('sha256').update('archive').digest('hex')
  const sums = Buffer.from(sha + '  ' + file + '\n')
  const zip = join(dir, 'release.zip')
  writeFileSync(join(dir, file), 'archive')
  writeFileSync(join(dir, 'SHA256SUMS'), sums)
  execFileSync('zip', ['-q', zip, file, 'SHA256SUMS'], { cwd: dir })
  assert.equal(archives(zip, sums, names, version)[0].name, names[0])
  assert.throws(() => archives(zip, Buffer.from('wrong'), names, version), /files differ/)
  assert.throws(() => archives(zip, sums, [...names, '@akariworks/reserve-sdk'], version), /Missing entries/)
  assert.throws(() => archives(zip, sums, [], version), /Unexpected or duplicate/)
  writeFileSync(join(dir, file), 'tampered')
  execFileSync('zip', ['-q', zip, file], { cwd: dir })
  assert.throws(() => archives(zip, sums, names, version), /Checksum mismatch for @akariworks\/reserve/)
})
