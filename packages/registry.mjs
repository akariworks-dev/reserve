import { execFileSync } from 'node:child_process'
import { names } from './release.mjs'
import { latest, notes } from './tags.mjs'

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
const newest = () => latest(git('tag', '--merged', 'HEAD', '--list', 'reserve-v*').split('\n'))

export function channel(version, mode) {
  const match = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(-rc\.(?:0|[1-9]\d*))?$/.exec(version)
  if (!match || mode !== (match[1] ? 'rc' : 'stable')) throw Error('Invalid release channel or version')
  return match[1] ? 'next' : 'latest'
}

export function verifySource(version, mode) {
  const tag = 'reserve-v' + version
  channel(version, mode)
  notes(tag)
  if (mode === 'stable') {
    if (newest() !== tag) throw Error('Expected the newest stable Reserve tag')
    if (git('cat-file', '-t', 'refs/tags/' + tag) !== 'tag') throw Error('Expected an annotated tag')
    if (git('rev-parse', 'refs/tags/' + tag + '^{commit}') !== git('rev-parse', 'HEAD')) {
      throw Error('Run stable staging on the tagged main commit')
    }
  }
}

// The calendar package first ships in 1.3. Earlier stable tags cover eight packages.
function included(name, version) {
  return name !== names.calendar || !/^(0\.|1\.[012]\.)/.test(version)
}

export async function audit(version, request = fetch) {
  channel(version, 'stable')
  const rows = await Promise.all(Object.values(names).filter(name => included(name, version)).map(async name => {
    try {
      const result = await request('https://registry.npmjs.org/' + name.replace('/', '%2f') + '/latest',
        { signal: AbortSignal.timeout(15000) })
      if (!result.ok) throw Error('HTTP ' + result.status)
      const pkg = await result.json()
      if (pkg.name !== name || !pkg.dist?.integrity) throw Error('invalid metadata')
      if (pkg.version !== version) throw Error('latest is ' + pkg.version + ', expected ' + version)
    } catch (error) {
      return name + ': ' + error.message
    }
  }))
  const errors = rows.filter(Boolean)
  if (errors.length) throw Error(errors.join('\n'))
}

if (import.meta.main) {
  if (process.argv[2] === '--source') verifySource(process.argv[3], process.argv[4])
  else {
    const version = newest().slice('reserve-v'.length)
    await audit(version)
    console.log('All expected npm latest tags match reserve-v' + version)
  }
}

// Inspect the entire selected batch before the first upload.
export async function pending(artifacts, version, mode, request = fetch) {
  const tag = channel(version, mode)
  const checked = await Promise.all(artifacts.map(async artifact => {
    const { name, integrity } = artifact
    const response = await request('https://registry.npmjs.org/' + name.replace('/', '%2f'),
      { signal: AbortSignal.timeout(15000) })
    if (!response.ok) throw Error(name + ': HTTP ' + response.status)
    const pkg = await response.json()
    if (pkg.name !== name || !pkg.versions || !pkg['dist-tags']) throw Error('Invalid registry data for ' + name)
    const published = pkg.versions[version]
    if (published) {
      if (published.dist?.integrity !== integrity) throw Error('Published archive mismatch for ' + name)
      if (pkg['dist-tags'][tag] !== version) throw Error('Distribution tag mismatch for ' + name)
      return null
    }
    if (mode === 'stable') {
      const current = pkg['dist-tags'].latest
      channel(current, mode)
      if (latest(['reserve-v' + current, 'reserve-v' + version]) !== 'reserve-v' + version ||
          current === version) throw Error('Cannot replace newer or equal latest for ' + name)
    }
    return artifact
  }))
  return checked.filter(Boolean)
}
