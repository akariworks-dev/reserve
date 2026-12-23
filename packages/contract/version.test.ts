import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { names } from '../release.mjs'
import { assertPromotion } from './promotion.ts'

test('fixed releases retain the optional Payload peer through two RCs and promotion', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'reserve-versions-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const put = (path: string, text: string) => writeFileSync(join(cwd, path), text)
  const copy = (path: string) => copyFileSync(path, join(cwd, path))
  const run = (command: string, ...args: string[]) => execFileSync(command, args, {
    cwd, env: { ...process.env, PATH: resolve('node_modules/.bin') + ':' + process.env.PATH },
  })
  mkdirSync(join(cwd, '.changeset'))
  for (const path of ['package.json', '.changeset/config.json', 'release.mjs', 'version.mjs', 'tags.mjs'])
    copy(path)
  for (const [dir, name] of Object.entries(names)) {
    mkdirSync(join(cwd, dir))
    const pkg = JSON.parse(readFileSync(dir + '/package.json', 'utf8'))
    pkg.version = '1.3.0'
    for (const deps of [pkg.dependencies, pkg.peerDependencies]) {
      for (const internal of Object.values(names)) if (deps?.[internal]) deps[internal] = pkg.version
    }
    put(dir + '/package.json', JSON.stringify(pkg))
    put(dir + '/CHANGELOG.md', '# ' + name + '\n')
    put(dir + '/README.md', readmeExample(name, '1.3.0'))
  }
  function readmeExample(name: string, version: string) {
    return `**Stable · ${version}.**
Stable ${version} is available.
npm install ${name}@${version} @akariworks/reserve@12.0.0-rc.2 pg@8
Install \`@akariworks/reserve-payload@${version}\` with the matching adapter.
Previous ${name}@1.2.0
`
  }
  function check(version: string) {
    run(process.execPath, 'version.mjs')
    const notes = run(process.execPath, 'tags.mjs', 'reserve-v' + version).toString()
    assert.doesNotMatch(notes, /^- Updated dependencies\n- Updated dependencies$/m)
    if (version === '1.4.0-rc.1') {
      assert.match(notes, /Add series\./)
      assert.match(notes, /Fix series\./)
      assert.ok(notes.includes('@akariworks/reserve-recurrence@' + version))
    }
    const pkg = JSON.parse(readFileSync(join(cwd, 'payload/package.json'), 'utf8'))
    const stable = version.includes('-rc.') ? '1.3.0' : version
    for (const [dir, name] of Object.entries(names)) {
      const readme = readFileSync(join(cwd, dir, 'README.md'), 'utf8')
      assert.equal(readme, readmeExample(name, stable))
    }
    assert.equal(pkg.peerDependencies[names.recurrence], version)
    assert.equal(pkg.peerDependenciesMeta[names.recurrence].optional, true)
    assert.ok(!(names.recurrence in pkg.dependencies))
    assert.equal(pkg.peerDependencies[names.waitlist], version)
    assert.equal(pkg.peerDependenciesMeta[names.waitlist].optional, true)
    assert.ok(!(names.waitlist in pkg.dependencies))
    return pkg
  }
  put('.changeset/first.md', '---\n"@akariworks/reserve-recurrence": minor\n---\n\nAdd series.\n')
  put('.changeset/another.md', '---\n"@akariworks/reserve-recurrence": patch\n---\n\nFix series.\n')
  run('changeset', 'pre', 'enter', 'rc')
  check('1.4.0-rc.1')
  put('.changeset/second.md', '---\n"@akariworks/reserve": patch\n---\n\nFix scheduling.\n')
  const rc = check('1.4.0-rc.2')
  run('changeset', 'pre', 'exit')
  const stable = check('1.4.0')
  assertPromotion(rc, stable)
  const changed = /changed beyond release versions/
  assert.throws(() => assertPromotion(rc, { ...stable, peerDependenciesMeta: {} }), changed)
  const peerDependencies = { ...stable.peerDependencies, payload: '*' }
  assert.throws(() => assertPromotion(rc, { ...stable, peerDependencies }), changed)
  rc.peerDependencies[names.recurrence] = '1.4.0-rc.1'
  assert.throws(() => assertPromotion(rc, stable), /must pin the release candidate/)
})
